import { Throttle } from '@nestjs/throttler';
import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Query,
} from '@nestjs/common';
import { ProvidersService } from './providers.service';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { AuthUserPayload } from '../../common/types/auth-user-payload.type';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import {
  CursorPaginationQuery,
  cursorPaginationSchema,
} from '../../common/dto/query.dto';
import { UpdateProviderProfileDto } from './dto/providers.dto';
import { SubmitVerificationDocumentsDto } from './dto/providers.dto';
import { idParamSchema } from '../../common/dto/id-param.schema';

@Controller('providers')
export class ProvidersController {
  constructor(private readonly providers: ProvidersService) {}

  @Get('me')
  @Roles('PROVIDER', 'BOTH')
  async getMyProfile(@CurrentUser() user: AuthUserPayload) {
    return this.providers.getMyProfile(user);
  }

  @Get('me/dashboard')
  @Roles('PROVIDER', 'BOTH')
  async getDashboard(@CurrentUser() user: AuthUserPayload) {
    return this.providers.getDashboard(user);
  }

  @Get('me/analytics')
  @Roles('PROVIDER', 'BOTH')
  // H5: reads up to 3 x 20,000 rows and aggregates in memory; the screen needs it rarely.
  // shortcut: per-row load stays; group by day in SQL once a business nears ~20k orders.
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async getAnalytics(
    @CurrentUser() user: AuthUserPayload,
    @Query('days') days?: string,
  ) {
    return this.providers.getAnalytics(user, Number(days) || 30);
  }

  @Patch('me')
  @Roles('PROVIDER', 'BOTH')
  async updateMyProfile(
    @CurrentUser() user: AuthUserPayload,
    @Body() dto: UpdateProviderProfileDto,
  ) {
    return this.providers.updateMyProfile(user, dto);
  }

  @Patch('me/verification-documents')
  @Roles('PROVIDER', 'BOTH')
  async submitVerificationDocuments(
    @CurrentUser() user: AuthUserPayload,
    @Body() dto: SubmitVerificationDocumentsDto,
  ) {
    return this.providers.submitVerificationDocuments(user, dto);
  }

  @Public()
  @Get(':id')
  async getPublicProfile(@Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.providers.getPublicProfile(id);
  }

  @Public()
  @Get(':id/reviews')
  async getPublicReviews(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Query(new ZodValidationPipe(cursorPaginationSchema))
    query: CursorPaginationQuery,
  ) {
    return this.providers.getPublicReviews(id, query.cursor, query.limit);
  }
}
