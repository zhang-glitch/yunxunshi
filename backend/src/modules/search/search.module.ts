import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';
import { Poem, PoemSchema } from '../../database/schemas/poem.schema';

@Module({
  imports: [MongooseModule.forFeature([{ name: Poem.name, schema: PoemSchema }])],
  controllers: [SearchController],
  providers: [SearchService],
})
export class SearchModule {}
