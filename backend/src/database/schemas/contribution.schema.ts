import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type ContributionDocument = Contribution & Document;

/**
 * 用户众包补充表
 * 与前端 services/contribution.js 的 LocalAdapter 记录形状保持一致，方便 RemoteAdapter 无缝切换。
 * 一条记录 = 一首诗的某一个 section（译文/赏析/诗中地…）的一次补充。
 */
@Schema({ collection: 'contributions', timestamps: true })
export class Contribution {
  @Prop({ required: true, unique: true, index: true })
  sourceId: string;

  @Prop({ required: true })
  poemId: string;

  @Prop()
  poemTitle: string;

  @Prop({ required: true })
  section: string; // translation | appreciation | annotation | place | authorBio | tags | intro

  // payload 形状随 section 变：string / string[] / places[]
  @Prop({ required: true, type: Object })
  payload: any;

  @Prop({ index: true })
  authorId: string;

  @Prop()
  authorName: string;

  @Prop({ default: 0 })
  likeCount: number;

  @Prop({ default: 0 })
  favCount: number;

  // 幂等去重：$addToSet 保证同一用户只赞/藏一次；计数用 $inc 原子更新
  @Prop({ type: [String], default: [], select: false })
  likedBy: string[];

  @Prop({ type: [String], default: [], select: false })
  favedBy: string[];

  @Prop({ default: 'published' })
  status: string; // published | pending | rejected；先直接发布，字段预留审核

  @Prop({ default: 'ai-paste' })
  source: string;

  @Prop({ default: 1 })
  schemaVersion: number;

  createdAt?: Date;
  updatedAt?: Date;
}

export const ContributionSchema = SchemaFactory.createForClass(Contribution);
// 详情页 overview：{poemId,status} 过滤 + {likeCount:-1,createdAt:1} 排序。
// 原索引在 section 处断档且无 createdAt，导致 overview 内存排序；这里按查询形状重建。
ContributionSchema.index({ poemId: 1, status: 1, likeCount: -1, createdAt: 1 });
// 某 section 的分页列表（带 section 过滤）
ContributionSchema.index({ poemId: 1, section: 1, status: 1, likeCount: -1, createdAt: 1 });
// 「我的补充」按作者 + 时间倒序
ContributionSchema.index({ authorId: 1, createdAt: -1 });
// 「我点赞的补充 / 我收藏的补充」：数组字段多键索引，否则每次全集合扫描 + 内存排序
ContributionSchema.index({ likedBy: 1, createdAt: -1 });
ContributionSchema.index({ favedBy: 1, createdAt: -1 });
