import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { ResponseInterceptor } from './common/response';
import { RequestGuardMiddleware } from './common/request-guard.middleware';
import { AuthMiddleware } from './common/auth.middleware';
import { User, UserSchema } from './database/schemas/user.schema';
import { PoemsModule } from './modules/poems/poems.module';
import { AuthorsModule } from './modules/authors/authors.module';
import { PlacesModule } from './modules/places/places.module';
import { SearchModule } from './modules/search/search.module';
import { MetaModule } from './modules/meta/meta.module';
import { ContributionsModule } from './modules/contributions/contributions.module';
import { UsersModule } from './modules/users/users.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    MongooseModule.forRoot(process.env.MONGO_URI || 'mongodb://localhost:27017/yunxunshi'),
    // AuthMiddleware 注册在 AppModule 上下文，需要 UserModel 在这里可见
    MongooseModule.forFeature([{ name: User.name, schema: UserSchema }]),
    PoemsModule,
    AuthorsModule,
    PlacesModule,
    SearchModule,
    MetaModule,
    ContributionsModule,
    UsersModule,
  ],
  providers: [{ provide: APP_INTERCEPTOR, useClass: ResponseInterceptor }],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    // 顺序：先请求防护（限流/安全头/私有缓存头），再身份鉴权。
    consumer.apply(RequestGuardMiddleware, AuthMiddleware).forRoutes('*');
  }
}
