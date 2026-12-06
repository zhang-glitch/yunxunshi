import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { Request, Response } from 'express';
import { randomBytes } from 'crypto';

/**
 * 全局异常出口：所有漏到 Nest 的异常统一包成 { code, message, data, requestId }，
 * 并保留原 HTTP 状态码。正常响应仍走 ResponseInterceptor——本 filter 只在抛异常时接管，
 * 不会对成功响应二次包裹，也不会改写 BadRequestException 的中文 message。
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exception');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();
    const requestId = randomBytes(6).toString('hex');

    let status = 500;
    let message = '服务器开小差了，请稍后再试';

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'string') {
        message = body;
      } else if (body && typeof body === 'object') {
        const b: any = body;
        // Nest 校验异常的 message 可能是数组，拼成一句中文，避免前端拿到 [object Object]
        message = Array.isArray(b.message)
          ? b.message.join('；')
          : String(b.message || b.error || message);
      }
    } else if (exception && typeof (exception as any).status === 'number') {
      // body-parser 的 PayloadTooLargeError 等是普通 Error，但带 status
      const s = (exception as any).status;
      if (s >= 400 && s < 600) status = s;
      if (status === 413) message = '请求内容过大，请精简后重试';
    }

    const where = `${req && req.method} ${req && req.originalUrl}`;
    if (status >= 500) {
      const stack = (exception as any) && (exception as any).stack
        ? String((exception as any).stack)
        : String(exception);
      this.logger.error(`${where} ${status} rid=${requestId} ${message}\n${stack}`);
    } else {
      this.logger.warn(`${where} ${status} rid=${requestId} ${message}`);
    }

    res.status(status).json({ code: status, message, data: null, requestId });
  }
}
