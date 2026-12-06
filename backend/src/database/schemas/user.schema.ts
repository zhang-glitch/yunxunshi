import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type UserDocument = User & Document;

export interface RecentAuthor {
  name: string;
  dynasty?: string;
  poemCount?: number;
}

/**
 * 用户表 —— 身份锚点 + 用户级资料/偏好
 * 身份来源：微信 openid（由服务端 code2Session 换取），前端只拿 userId。
 * userId 对外稳定，contributions/favorites/histories 都用它关联。
 */
@Schema({ collection: 'users', timestamps: true })
export class User {
  @Prop({ required: true, unique: true, index: true })
  userId: string;

  // sparse：登录未接入前允许缺省，避免多个本地用户空 openid 撞唯一索引
  @Prop({ unique: true, sparse: true })
  openid?: string;

  @Prop({ default: '' })
  unionid: string;

  @Prop({ default: '诗友' })
  nickName: string;

  // 微信授权头像：未授权为空（前端显示「诗」字占位）；授权后存 data:image/...;base64 或图片 URL。
  // 微信只给临时链接，所以前端读成 base64 直接入库，换设备也能恢复。
  @Prop({ default: '' })
  avatarUrl: string;

  @Prop({ default: false })
  pinyin: boolean;

  // 最近用诗人，最多 6 条（前端 store.addRecentAuthor 的云端版）
  @Prop({ type: Array, default: [] })
  recentAuthors: RecentAuthor[];

  @Prop({ default: 'active', index: true })
  status: string;

  @Prop()
  lastLoginAt?: Date;

  createdAt?: Date;
  updatedAt?: Date;
}

export const UserSchema = SchemaFactory.createForClass(User);
