import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import * as https from 'https';
import { User } from '../../database/schemas/user.schema';

/**
 * 微信服务端能力：access_token 维护 + 文本内容安全识别。
 *
 * 设计原则：
 * 1. token 必须缓存。stable_token 有效期 7200s，每次提交现取既浪费配额又会互相顶号。
 *    用官方推荐的 stable_token 接口（普通模式重复取返回同一个 token），提前 5 分钟续期。
 * 2. 审核失败不能阻断用户提交。微信接口依赖外网 + 配额 + 用户近两小时活跃，
 *    任何"不可判定"的情况（未登录/网络失败/配额耗尽/61010）一律放行，不把系统故障转嫁给用户。
 *    只有明确返回 risky / review 才拒绝。
 */

type Verdict = 'pass' | 'risky' | 'review' | 'skip';

interface TokenResult {
  access_token?: string;
  expires_in?: number;
  errcode?: number;
  errmsg?: string;
}

interface SecCheckResult {
  errcode?: number;
  errmsg?: string;
  result?: { suggest?: string; label?: number };
}

/** 统一 POST JSON。只发到微信官方域名，path 由调用方给定 */
function postJson(path: string, body: any, timeoutMs = 8000): Promise<any> {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body), 'utf8');
    const req = https.request(
      {
        hostname: 'api.weixin.qq.com',
        path,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': data.length,
        },
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => {
          try {
            resolve(JSON.parse(raw));
          } catch (e) {
            reject(new Error('微信接口返回格式异常'));
          }
        });
      },
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

@Injectable()
export class WechatService {
  private readonly logger = new Logger(WechatService.name);
  private cachedToken = '';
  private tokenExpireAt = 0;
  private tokenInFlight: Promise<string> | null = null;

  constructor(@InjectModel(User.name) private userModel: Model<User>) {}

  isConfigured(): boolean {
    return !!(process.env.WX_APPID && process.env.WX_APPSECRET);
  }

  /**
   * 前端只见 userId（openid 的哈希），审核接口却必须要 openid 原文。
   * 从 users 表按 userId 反查，未登录的本地随机身份查不到 → 返回空，调用方跳过审核。
   */
  async openidOf(userId: string): Promise<string> {
    if (!userId || !this.isConfigured()) return '';
    try {
      const doc: any = await this.userModel.findOne({ userId }).select('openid').lean();
      return doc && doc.openid ? String(doc.openid) : '';
    } catch (e) {
      this.logger.warn('查询 openid 失败，本次跳过内容安全检测');
      return '';
    }
  }

  /** 取 access_token；并发只取一次，提前 5 分钟过期避免边界失效 */
  async getAccessToken(forceRefresh = false): Promise<string> {
    if (!this.isConfigured()) throw new Error('微信凭证未配置');
    if (!forceRefresh && this.cachedToken && Date.now() < this.tokenExpireAt) return this.cachedToken;
    if (this.tokenInFlight) return this.tokenInFlight;

    this.tokenInFlight = (async () => {
      const res: TokenResult = await postJson('/cgi-bin/stable_token', {
        grant_type: 'client_credential',
        appid: process.env.WX_APPID,
        secret: process.env.WX_APPSECRET,
        force_refresh: forceRefresh,
      });
      if (!res || !res.access_token) {
        throw new Error('获取 access_token 失败：' + ((res && res.errmsg) || '未知错误'));
      }
      this.cachedToken = res.access_token;
      // expires_in 是 7200s 之内的值；减 5 分钟留刷新余量，且至少留 60s 防止异常值
      this.tokenExpireAt = Date.now() + Math.max(60, (res.expires_in || 7200) - 300) * 1000;
      return this.cachedToken;
    })().finally(() => { this.tokenInFlight = null; });

    return this.tokenInFlight;
  }

  /**
   * 文本内容安全识别（msgSecCheck v2）。
   * scene：1=资料（昵称），2=评论（UGC 补充）。
   * 返回 pass / risky / review / skip；skip 表示无法判定，业务方应放行。
   */
  async checkText(content: string, openid: string, scene = 2, nickname?: string): Promise<Verdict> {
    const text = String(content || '').trim().slice(0, 2500); // 微信硬限制 2500 字
    if (!text || !openid || !this.isConfigured()) return 'skip';

    try {
      const token = await this.getAccessToken();
      const body: any = { openid, scene, version: 2, content: text };
      if (nickname) body.nickname = String(nickname).slice(0, 32);
      const url = '/wxa/msg_sec_check?access_token=' + encodeURIComponent(token);
      let res: SecCheckResult = await postJson(url, body);

      // token 被顶号/过期时强制刷新重试一次（stable_token 理论不会，防御性处理）
      if (res && (res.errcode === 40001 || res.errcode === 42001)) {
        const fresh = await this.getAccessToken(true);
        res = await postJson('/wxa/msg_sec_check?access_token=' + encodeURIComponent(fresh), body);
      }

      if (!res || res.errcode !== 0) {
        // 61010：用户近两小时未访问小程序，属身份时效问题而非内容违规，不阻断提交
        this.logger.warn(`内容安全检测不可用（errcode=${res && res.errcode}），本次放行`);
        return 'skip';
      }
      const suggest = res.result && res.result.suggest;
      return suggest === 'risky' || suggest === 'review' ? suggest : 'pass';
    } catch (e: any) {
      this.logger.warn('内容安全检测失败，本次放行：' + (e && e.message ? e.message : e));
      return 'skip';
    }
  }
}
