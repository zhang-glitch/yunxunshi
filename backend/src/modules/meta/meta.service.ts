import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model } from 'mongoose';
import { Poem } from '../../database/schemas/poem.schema';
import { Author } from '../../database/schemas/author.schema';
import { Dynasty } from '../../database/schemas/meta.schema';
import { PoemType } from '../../database/schemas/meta.schema';

@Injectable()
export class MetaService {
  constructor(
    @InjectConnection() private connection: Connection,
    @InjectModel(Poem.name) private poemModel: Model<Poem>,
    @InjectModel(Author.name) private authorModel: Model<Author>,
    @InjectModel(Dynasty.name) private dynastyModel: Model<Dynasty>,
    @InjectModel(PoemType.name) private typeModel: Model<PoemType>,
  ) {}

  async stats() {
    // 首页「收录 N 首」只需数量级正确，用 estimatedDocumentCount（WiredTiger 元数据，2ms）
    // 替代 countDocuments 全表扫描（实测数百毫秒，四个 count 串起来首页白屏半秒）
    const [poems, authors, dynasties, types] = await Promise.all([
      this.poemModel.estimatedDocumentCount(),
      this.authorModel.estimatedDocumentCount(),
      this.dynastyModel.estimatedDocumentCount(),
      this.typeModel.estimatedDocumentCount(),
    ]);
    return { poems, authors, dynasties, types };
  }

  dynasties() {
    return this.dynastyModel.find().sort({ sortNo: 1, count: -1 }).select('name count -_id').lean();
  }

  types() {
    return this.typeModel.find().sort({ sortNo: 1, count: -1 }).select('name count -_id').lean();
  }

  health() {
    // 用 NestJS 注入的真实连接（全局 connection 是另一个实例，恒为 0，会误报 degraded）
    const state = this.connection.readyState; // 1 = connected
    // 默认走 MongoDB 三级策略；显式配置 MEILI_* 时才尝试 Meilisearch。
    // 暴露实际搜索模式，便于排查"为什么搜索变慢了"，而不是静默退化。
    const searchEngine = process.env.MEILI_HOST && process.env.MEILI_KEY ? 'meilisearch' : 'mongodb-fallback';
    return {
      ok: state === 1,
      service: state === 1 ? 'yunxunshi-api' : 'degraded',
      mongoState: state,
      searchEngine,
    };
  }
}
