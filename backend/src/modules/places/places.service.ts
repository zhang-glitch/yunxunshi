import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Place } from '../../database/schemas/place.schema';
import { PoemPlace } from '../../database/schemas/poem-place.schema';
import { Poem } from '../../database/schemas/poem.schema';

@Injectable()
export class PlacesService {
  constructor(
    @InjectModel(Place.name) private placeModel: Model<Place>,
    @InjectModel(PoemPlace.name) private linkModel: Model<PoemPlace>,
    @InjectModel(Poem.name) private poemModel: Model<Poem>,
  ) {}

  async list(poemId?: string, city?: string) {
    if (poemId) {
      const links = await this.linkModel.find({ poemId }).lean();
      return this.placeModel.find({ sourceId: { $in: links.map((l) => l.placeId) } }).lean();
    }
    const filter: any = {};
    if (city) filter.city = { $regex: String(city).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') };
    // poemCount 从 poem_places 实时聚合：地点只有十余条，代价极低，且用户补充后无需回写冗余字段
    const counts = await this.linkModel.aggregate([
      { $group: { _id: '$placeId', n: { $sum: 1 } } },
    ]);
    const countMap = new Map(counts.map((c) => [c._id, c.n]));
    const list = await this.placeModel.find(filter).lean();
    return list
      .map((p) => ({ ...p, poemCount: countMap.get(p.sourceId) || 0 }))
      .sort((a, b) => b.poemCount - a.poemCount);
  }

  /**
   * 全部地点关联的诗词（去重 + 分页）。
   * 从 poem_places 取所有 poemId（distinct 天然去重），再分页查 poems。
   * 供诗中地页空输入时的默认列表用，替代前端逐地点请求再拼接（会漏地点、重复、无法分页）。
   */
  async allPoems(page = 1, pageSize = 20) {
    const safePage = Math.min(1000, Math.max(1, Math.floor(Number(page)) || 1));
    const size = Math.min(100, Math.max(1, Math.floor(Number(pageSize)) || 20));
    const ids = (await this.linkModel.distinct('poemId')).filter(Boolean);
    if (!ids.length) return { total: 0, page: safePage, pageSize: size, list: [] };
    const [total, list] = await Promise.all([
      this.poemModel.countDocuments({ sourceId: { $in: ids } }),
      this.poemModel.find({ sourceId: { $in: ids } })
        .select('sourceId title authorName dynasty type content')
        // 复合排序保证跨页稳定，避免只按 sortNo 并列时顺序漂移
        .sort({ sortNo: -1, _id: 1 })
        .skip((safePage - 1) * size)
        .limit(size)
        .lean(),
    ]);
    return { total, page: safePage, pageSize: size, list };
  }

  /** 某地点关联的诗，双向查询 */
  async poems(placeId: string, page = 1, pageSize = 20) {
    const safePage = Math.min(1000, Math.max(1, Math.floor(Number(page)) || 1));
    const size = Math.min(100, Math.max(1, Math.floor(Number(pageSize)) || 20));
    const links = await this.linkModel.find({ placeId }).lean();
    const ids = links.map((l) => l.poemId);
    const [total, list] = await Promise.all([
      this.poemModel.countDocuments({ sourceId: { $in: ids } }),
      this.poemModel.find({ sourceId: { $in: ids } })
        .select('sourceId title authorName dynasty type content')
        .sort({ sortNo: -1, _id: 1 })
        .skip((safePage - 1) * size)
        .limit(size)
        .lean(),
    ]);
    return { total, page: safePage, pageSize: size, list };
  }
}
