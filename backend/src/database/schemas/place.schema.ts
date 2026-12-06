import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type PlaceDocument = Place & Document;

/** 名胜地点表 */
@Schema({ collection: 'places', timestamps: true })
export class Place {
  @Prop({ required: true, unique: true, index: true })
  sourceId: string;

  @Prop({ index: true })
  name: string;

  @Prop()
  city: string;

  @Prop()
  desc: string;

  @Prop()
  lat?: number;

  @Prop()
  lng?: number;

  @Prop({ type: [String], default: [] })
  aliases: string[];

  // poemCount 不再存库：由 poem_places 实时聚合（见 PlacesService.list），避免双写漂移

  @Prop()
  source: string;

  createdAt?: Date;
  updatedAt?: Date;
}

export const PlaceSchema = SchemaFactory.createForClass(Place);
