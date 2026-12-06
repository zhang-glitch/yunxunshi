import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type PoemPlaceDocument = PoemPlace & Document;

/**
 * 诗词↔地点 多对多关联表
 * 解决旧版「按标题字符串匹配」的痛点：一首诗可关联多个地点，一个地点可反查多首诗
 */
@Schema({ collection: 'poem_places', timestamps: true })
export class PoemPlace {
  @Prop({ required: true, index: true })
  poemId: string;

  @Prop({ required: true, index: true })
  placeId: string;

  @Prop({ default: 'written_here' })
  relation: string; // written_here | mentioned | birthplace
}

export const PoemPlaceSchema = SchemaFactory.createForClass(PoemPlace);
PoemPlaceSchema.index({ poemId: 1, placeId: 1 }, { unique: true });
