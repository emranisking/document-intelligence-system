import {
  Body, CanActivate, ConflictException, Controller, createParamDecorator, ExecutionContext, ForbiddenException, Get,
  HttpCode, Injectable, Post, Res, SetMetadata, UnauthorizedException, BadRequestException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Throttle } from '@nestjs/throttler';
import * as bcrypt from 'bcryptjs';
import { Response } from 'express';
import { config } from '../../config';
import { Db } from '../../database/db';

export interface AuthUser { id: string; tenantId: string; email: string; role: 'admin' | 'reviewer' | 'viewer' }

export const Public = () => SetMetadata('public', true);
export const Roles = (...roles: AuthUser['role'][]) => SetMetadata('roles', roles);
export const User = createParamDecorator((_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest().user);

/** Every route needs a valid token unless marked @Public. Cookie for the browser, Bearer for API clients. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly jwt: JwtService, private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext) {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride('public', targets)) return true;
    const request = context.switchToHttp().getRequest();
    const token = request.headers.authorization?.replace(/^Bearer /, '') ?? request.cookies?.token;
    if (!token) throw new UnauthorizedException('Sign in required');
    try {
      request.user = await this.jwt.verifyAsync(token);
    } catch {
      throw new UnauthorizedException('Session expired');
    }
    const roles = this.reflector.getAllAndOverride<string[]>('roles', targets);
    if (roles && !roles.includes(request.user.role)) throw new ForbiddenException('Your role does not allow this');
    return true;
  }
}

@Controller('api')
export class AuthController {
  constructor(private readonly db: Db, private readonly jwt: JwtService) {}

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('auth/login')
  @HttpCode(200)
  async login(@Body() body: any, @Res({ passthrough: true }) response: Response) {
    const email = String(body?.email ?? '').toLowerCase();
    const [user] = await this.db.query('SELECT * FROM users WHERE email=$1', [email]);
    const valid = user && (await bcrypt.compare(String(body?.password ?? ''), user.password_hash));
    if (!valid) throw new UnauthorizedException('Wrong email or password');
    const profile: AuthUser = { id: user.id, tenantId: user.tenant_id, email: user.email, role: user.role };
    const token = await this.jwt.signAsync(profile);
    response.cookie('token', token, { httpOnly: true, sameSite: 'strict', secure: config.secureCookies, maxAge: 8 * 3600_000 });
    return { token, user: profile };
  }

  @Public()
  @Post('auth/logout')
  @HttpCode(204)
  logout(@Res({ passthrough: true }) response: Response) {
    response.clearCookie('token');
  }

  @Get('auth/me')
  me(@User() user: AuthUser) {
    return { id: user.id, email: user.email, role: user.role };
  }

  @Roles('admin')
  @Post('users')
  async createUser(@User() admin: AuthUser, @Body() body: any) {
    const { email, password, role } = body ?? {};
    if (!/^\S+@\S+\.\S+$/.test(email ?? '') || String(password ?? '').length < 10 || !['admin', 'reviewer', 'viewer'].includes(role)) {
      throw new BadRequestException('email, a password of 10+ characters and role (admin|reviewer|viewer) are required');
    }
    const rows = await this.db.query(
      `INSERT INTO users (tenant_id, email, password_hash, role) VALUES ($1,$2,$3,$4) ON CONFLICT (email) DO NOTHING
       RETURNING id, email, role`,
      [admin.tenantId, String(email).toLowerCase(), await bcrypt.hash(password, 12), role],
    );
    if (!rows.length) throw new ConflictException('A user with this email already exists');
    return rows[0];
  }
}
