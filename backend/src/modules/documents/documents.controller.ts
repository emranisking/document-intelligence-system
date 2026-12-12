import {
  BadRequestException, Controller, Get, HttpCode, Param, Post, Query, Res, UploadedFiles, UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { Response } from 'express';
import { diskStorage } from 'multer';
import * as os from 'os';
import { config } from '../../config';
import { AuthUser, Roles, User } from '../auth/auth';
import { DocumentsService } from './documents.service';

@Controller('api/documents')
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  @Roles('admin', 'reviewer')
  @Post('upload')
  @HttpCode(202)
  @UseInterceptors(
    FilesInterceptor('files', config.maxFilesPerUpload, {
      storage: diskStorage({ destination: os.tmpdir() }), // streamed to disk, never held in memory
      limits: { fileSize: config.maxFileMb * 1024 * 1024, files: config.maxFilesPerUpload },
    }),
  )
  upload(@User() user: AuthUser, @UploadedFiles() files?: Express.Multer.File[]) {
    if (!files?.length) throw new BadRequestException('Attach at least one file in the "files" field');
    return this.documents.upload(user, files);
  }

  @Get()
  list(@User() user: AuthUser, @Query('status') status?: string, @Query('page') page?: string, @Query('pageSize') size?: string) {
    return this.documents.list(user, status, Number(page), Number(size));
  }

  @Get('stats')
  stats(@User() user: AuthUser) {
    return this.documents.stats(user);
  }

  @Get(':id')
  find(@User() user: AuthUser, @Param('id') id: string) {
    return this.documents.find(user, id).then(({ storage_key, ...rest }) => rest);
  }

  @Get(':id/status')
  status(@User() user: AuthUser, @Param('id') id: string) {
    return this.documents.status(user, id);
  }

  @Get(':id/results')
  results(@User() user: AuthUser, @Param('id') id: string, @Query('page') page?: string, @Query('pageSize') size?: string) {
    return this.documents.results(user, id, Number(page), Number(size));
  }

  @Get(':id/pages')
  pages(@User() user: AuthUser, @Param('id') id: string) {
    return this.documents.pages(user, id);
  }

  @Get(':id/file')
  async file(@User() user: AuthUser, @Param('id') id: string, @Res() response: Response) {
    const file = await this.documents.file(user, id);
    response.set({
      'Content-Type': file.mime,
      'Content-Disposition': `${/pdf|jpeg|png/.test(file.mime) ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
      'Content-Security-Policy': "frame-ancestors 'self'",
      'Cache-Control': 'private, no-store',
    });
    response.send(file.data);
  }

  @Roles('admin', 'reviewer')
  @Post(':id/reprocess')
  @HttpCode(202)
  reprocess(@User() user: AuthUser, @Param('id') id: string) {
    return this.documents.reprocess(user, id);
  }
}
