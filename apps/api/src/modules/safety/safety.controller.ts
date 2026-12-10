import { Body, Controller, Delete, Get, Param, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { idParamSchema } from '../../common/dto/id-param.schema';
import type { AuthUserPayload } from '../../common/types/auth-user-payload.type';
import { AdminAuthGuard } from '../auth/guards/admin.guard';
import { CreateBlockDto, CreateReportDto, ResolveReportDto } from './safety.dto';
import { SafetyService } from './safety.service';

@Controller()
export class SafetyController {
  constructor(private readonly safety: SafetyService) {}

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('reports')
  report(@CurrentUser() user: AuthUserPayload, @Body() dto: CreateReportDto) {
    return this.safety.report(user, dto);
  }

  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('blocks')
  block(@CurrentUser() user: AuthUserPayload, @Body() dto: CreateBlockDto) {
    return this.safety.block(user, dto);
  }

  @Get('blocks')
  listBlocks(@CurrentUser() user: AuthUserPayload) {
    return this.safety.listBlocks(user);
  }

  @Delete('blocks/:id')
  unblock(@CurrentUser() user: AuthUserPayload, @Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.safety.unblock(user, id);
  }

  @Get('admin/reports')
  @UseGuards(AdminAuthGuard)
  @Roles('ADMIN')
  listReports() {
    return this.safety.listOpenReports();
  }

  @Post('admin/reports/:id/resolve')
  @UseGuards(AdminAuthGuard)
  @Roles('ADMIN')
  resolve(
    @CurrentUser('sub') adminId: string,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body() dto: ResolveReportDto,
  ) {
    return this.safety.resolve(adminId, id, dto);
  }
}
