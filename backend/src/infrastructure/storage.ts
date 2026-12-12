import { CreateBucketCommand, GetObjectCommand, HeadBucketCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Injectable, OnModuleInit } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { config } from '../config';

/** Original files live outside the database: on local disk, or in MinIO / any S3 compatible store. */
@Injectable()
export class Storage implements OnModuleInit {
  private readonly s3 =
    config.storageDriver === 's3'
      ? new S3Client({
          endpoint: config.s3.endpoint,
          region: config.s3.region,
          forcePathStyle: true,
          credentials: { accessKeyId: config.s3.accessKeyId, secretAccessKey: config.s3.secretAccessKey },
        })
      : null;

  async onModuleInit() {
    if (!this.s3) return void fs.mkdirSync(config.storageDir, { recursive: true });
    try {
      await this.s3.send(new HeadBucketCommand({ Bucket: config.s3.bucket }));
    } catch {
      await this.s3.send(new CreateBucketCommand({ Bucket: config.s3.bucket })).catch((error) => {
        if (error.name !== 'BucketAlreadyOwnedByYou') throw error;
      });
    }
  }

  async put(key: string, sourceFile: string): Promise<void> {
    if (this.s3) {
      const body = fs.createReadStream(sourceFile);
      const length = (await fs.promises.stat(sourceFile)).size;
      await this.s3.send(new PutObjectCommand({ Bucket: config.s3.bucket, Key: key, Body: body, ContentLength: length }));
      return;
    }
    const target = path.join(config.storageDir, key);
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    await fs.promises.copyFile(sourceFile, target);
  }

  async get(key: string): Promise<Buffer> {
    if (this.s3) {
      const object = await this.s3.send(new GetObjectCommand({ Bucket: config.s3.bucket, Key: key }));
      return Buffer.from(await object.Body!.transformToByteArray());
    }
    return fs.promises.readFile(path.join(config.storageDir, key));
  }
}
