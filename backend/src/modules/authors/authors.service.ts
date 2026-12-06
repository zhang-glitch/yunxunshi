import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Author } from '../../database/schemas/author.schema';

@Injectable()
export class AuthorsService {
  constructor(@InjectModel(Author.name) private model: Model<Author>) {}

  async list(page = 1, pageSize = 20, dynasty?: string, keyword?: string) {
    // clamp 后返回值与查询用同一个 size，避免 page_size=1000 时实际只给 100 条但 pages 按 1000 算
    const safePage = Math.min(1000, Math.max(1, Math.floor(Number(page)) || 1));
    const size = Math.min(100, Math.max(1, Math.floor(Number(pageSize)) || 20));
    const filter: any = {};
    if (dynasty) filter.dynasty = dynasty;
    // 诗人名模糊搜索：2.5 万作者量级用正则足够，转义避免用户输入被当作正则语法
    const kw = String(keyword || '').trim();
    if (kw) {
      const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.name = { $regex: escaped, $options: 'i' };
    }
    const [total, list] = await Promise.all([
      this.model.countDocuments(filter),
      this.model.find(filter)
        // 搜索联想只需要展示名字与朝代，不把长篇小传带回小程序
        .select(kw ? 'sourceId name dynasty poemCount' : 'sourceId name dynasty years title style bio birthYear deathYear poemCount')
        .sort({ poemCount: -1, name: 1, _id: 1 })
        .skip((safePage - 1) * size)
        .limit(size)
        .lean(),
    ]);
    return { total, page: safePage, pageSize: size, pages: Math.ceil(total / size), list };
  }

  async detail(id: string) {
    const a = await this.model.findOne({ $or: [{ sourceId: id }, { name: id }] }).lean();
    if (!a) return null;
    return { ...a, bio: a.bio || a.desc || '' };
  }
}
