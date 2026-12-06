import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type AuthorDocument = Author & Document;

/**
 * 诗人表
 * bio（白话小传）优先展示，缺失回退 desc（源原文小传），两者皆无显示暂无
 */
@Schema({ collection: 'authors', timestamps: true })
export class Author {
  @Prop({ required: true, unique: true, index: true })
  sourceId: string;

  @Prop()
  name: string;

  @Prop({ index: true })
  dynasty: string;

  @Prop()
  birthYear?: string;

  @Prop()
  deathYear?: string;

  @Prop()
  years?: string;

  @Prop()
  title?: string;

  @Prop()
  style?: string;

  @Prop()
  bio?: string;

  @Prop()
  desc?: string;

  @Prop({ default: 0 })
  poemCount: number;

  @Prop()
  source: string;

  createdAt?: Date;
  updatedAt?: Date;
}

export const AuthorSchema = SchemaFactory.createForClass(Author);
// name 单字段被 {name,dynasty} 最左前缀覆盖，不重复建；dynasty 单独筛启用 @Prop(index)
AuthorSchema.index({ name: 1, dynasty: 1 });
// 诗人列表按 poemCount:-1,name:1 排序，原来 25k 文档内存排序 54~96ms
AuthorSchema.index({ poemCount: -1, name: 1 });
