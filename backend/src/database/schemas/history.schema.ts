import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type HistoryDocument = History & Document;

/**
 * 浏览记录表
 * 一条记录 = 某用户浏览过的一首诗（按诗去重，重复浏览只更新 viewedAt）。
 * 全量存储不裁剪：统计 countDocuments 可一直涨；列表查询只取最近 50 条。
 */
@Schema({ collection: 'histories', timestamps: true })
export class History {
  @Prop({ required: true })
  userId: string;

  @Prop({ required: true, index: true })
  poemId: string;

  @Prop()
  poemTitle: string;

  @Prop()
  authorName: string;

  @Prop()
  dynasty: string;

  @Prop({ required: true })
  viewedAt: Date;

  createdAt?: Date;
  updatedAt?: Date;
}

export const HistorySchema = SchemaFactory.createForClass(History);
HistorySchema.index({ userId: 1, poemId: 1 }, { unique: true });
HistorySchema.index({ userId: 1, viewedAt: -1 });
