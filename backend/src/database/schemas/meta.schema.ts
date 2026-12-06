import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

/** 朝代字典 */
@Schema({ collection: 'dynasties' })
export class Dynasty extends Document {
  @Prop({ required: true, unique: true })
  name: string;

  @Prop({ default: 0 })
  sortNo: number;

  @Prop({ default: 0 })
  count: number;
}
export const DynastySchema = SchemaFactory.createForClass(Dynasty);

/** 体裁字典 */
@Schema({ collection: 'types' })
export class PoemType extends Document {
  @Prop({ required: true, unique: true })
  name: string;

  @Prop({ default: 0 })
  sortNo: number;

  @Prop({ default: 0 })
  count: number;
}
export const TypeSchema = SchemaFactory.createForClass(PoemType);
