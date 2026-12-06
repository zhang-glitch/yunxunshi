import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { MetaController } from './meta.controller';
import { MetaService } from './meta.service';
import { Poem, PoemSchema } from '../../database/schemas/poem.schema';
import { Author, AuthorSchema } from '../../database/schemas/author.schema';
import { Dynasty, DynastySchema, PoemType, TypeSchema } from '../../database/schemas/meta.schema';

@Module({
  imports: [MongooseModule.forFeature([
    { name: Poem.name, schema: PoemSchema },
    { name: Author.name, schema: AuthorSchema },
    { name: Dynasty.name, schema: DynastySchema },
    { name: PoemType.name, schema: TypeSchema },
  ])],
  controllers: [MetaController],
  providers: [MetaService],
})
export class MetaModule {}
