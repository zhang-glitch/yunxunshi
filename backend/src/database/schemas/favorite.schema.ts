import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type FavoriteDocument = Favorite & Document;

/**
 * 诗词收藏表
 * 一条记录 = 某用户收藏的一首诗；{userId, poemId} 联合唯一防重复收藏。
 * 冗余标题/作者/朝代快照，列表页免联表查询；详情仍跳 poems 接口取全文。
 */
@Schema({ collection: 'favorites', timestamps: true })
export class Favorite {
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

  createdAt?: Date;
  updatedAt?: Date;
}

export const FavoriteSchema = SchemaFactory.createForClass(Favorite);
FavoriteSchema.index({ userId: 1, poemId: 1 }, { unique: true });
FavoriteSchema.index({ userId: 1, createdAt: -1 });
