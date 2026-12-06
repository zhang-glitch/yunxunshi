import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema } from 'mongoose';

export type PoemDocument = Poem & Document;

/**
 * 诗词主表
 * 设计要点（见 数据库设计.md）：
 *  - sourceId 为源数据 id，唯一去重键；对外 ID 直接用它
 *  - 内容字段可空：源数据只有约 12% 名篇带译文赏析
 *  - 冗余 authorName 避免列表 N+1 查询
 *  - contentFlat 去标点，供 char 包含查询与搜索索引
 */
@Schema({ collection: 'poems', timestamps: true })
export class Poem {
  @Prop({ required: true, unique: true })
  sourceId: string;

  @Prop({ required: true })
  title: string;

  @Prop()
  authorId: string;

  @Prop()
  authorName: string;

  @Prop()
  dynasty: string;

  @Prop()
  type: string;

  @Prop({ type: [String], default: [] })
  content: string[];

  @Prop()
  contentFlat: string;

  /** contentFlat 的去重字符集合：飞花令/含字筛选的多键索引载体。
   *  contentFlat 中缀正则无法走 B-tree（全表扫描秒级），
   *  chars 多键索引等值查询 count 71ms / 列表 18ms。入库时由 import 脚本回填。 */
  @Prop({ type: [String], default: [] })
  chars: string[];

  /** 飞花令/随机接口的均匀采样载体：导入时写入固定 rand∈[0,1)，
   *  查询随机取阈值 r、rand>=r 升序取 N 条、不足从 rand<r 倒序补，
   *  纯索引、分布均匀。旧「$limit 2000 + $sample」固定窗口会严重偏置（85% 元诗）。 */
  @Prop({ default: 0 })
  rand: number;

  // —— 内容字段（可空）——
  @Prop()
  translation?: string;

  @Prop()
  appreciation?: string;

  @Prop({ type: [String], default: [] })
  annotation?: string[];

  @Prop()
  intro?: string;

  @Prop({ type: [String], default: [] })
  tags: string[];

  // —— 元信息 ——
  @Prop()
  source: string;

  @Prop({ default: false })
  hasContent: boolean;

  @Prop({ default: 0 })
  sortNo: number;

  createdAt?: Date;
  updatedAt?: Date;
}

export const PoemSchema = SchemaFactory.createForClass(Poem);

// —— 索引按 MongoDB ESR 规则 + 实际查询形状设计，单字段索引已被复合索引最左前缀覆盖，不重复建 ——
// 列表默认排序 sortNo:-1,_id:1：无过滤时全表按序扫描需走此索引（原缺此索引导致 898ms 全表扫描）
PoemSchema.index({ sortNo: -1, _id: 1 });
// 分类页：朝代/体裁/诗人各筛选项 + 同一排序，复合索引把过滤与排序一起吃掉
PoemSchema.index({ dynasty: 1, sortNo: -1, _id: 1 });
PoemSchema.index({ type: 1, sortNo: -1, _id: 1 });
PoemSchema.index({ authorId: 1, sortNo: -1, _id: 1 });
// 前端分类页传的是诗人「姓名」而非 id（applyFilters 把非 id 值放进 authorName），
// 原索引全以 authorId 为前缀，姓名筛选走不到 → 全表扫描 + 内存排序。补姓名索引。
PoemSchema.index({ authorName: 1, sortNo: -1, _id: 1 });
// 组合筛选：dynasty+type+authorName 同时出现（前端传姓名不是 id，authorId 那条已删）
PoemSchema.index({ dynasty: 1, type: 1, authorName: 1, sortNo: -1, _id: 1 });
// 名篇池（今日一诗）：hasContent + 排序
PoemSchema.index({ hasContent: 1, sortNo: -1, _id: 1 });
// 飞花令含字查询：chars 多键索引等值匹配（contentFlat 正则走不了索引，见字段注释）
PoemSchema.index({ chars: 1 }, { name: 'chars_1' });
// 均匀随机采样：飞花令 {chars,rand}、首页名篇池 {hasContent,rand}、全库 {rand}
PoemSchema.index({ chars: 1, rand: 1 });
PoemSchema.index({ hasContent: 1, rand: 1 });
PoemSchema.index({ rand: 1 });
// 搜索已弃用 $text（对中文无效，改三级策略），text 索引不再需要：
// 每集合只允许一个 text 索引，import-server.js 曾用原生 driver 建无 name 的 text 索引，
// 与这里的 poem_text_idx 定义冲突，Mongoose 启动时 autoIndex 会报错。两处都已删除。
