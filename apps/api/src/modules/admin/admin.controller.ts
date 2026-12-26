import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AdminService } from './admin.service';
import { VerifyProviderDto } from './dto/verify-provider.dto';
import { GaragePriceDto } from './dto/garage-price.dto';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { AuthUserPayload } from '../../common/types/auth-user-payload.type';
import { AdminAuthGuard } from '../auth/guards/admin.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import {
  ProviderAdminQuery,
  providerAdminQuerySchema,
  AdminActivityQuery,
  adminActivityQuerySchema,
  AdminOrdersQuery,
  adminOrdersQuerySchema,
  AdminBookingsQuery,
  adminBookingsQuerySchema,
  AdminLookupQuery,
  adminLookupQuerySchema,
} from '../../common/dto/query.dto';
import { idParamSchema } from '../../common/dto/id-param.schema';

@Controller('admin')
@UseGuards(AdminAuthGuard)
@Roles('ADMIN')
export class AdminController {
  constructor(private readonly service: AdminService) {}

  @Get('overview')
  async getOverview() {
    return this.service.getOverview();
  }

  /** Find anything by its Weyro reference number, e.g. GET /admin/lookup?ref=J-261127-0042-6 */
  @Get('lookup')
  async lookup(@Query(new ZodValidationPipe(adminLookupQuerySchema)) query: AdminLookupQuery) {
    return this.service.lookup(query.ref);
  }

  /** Full detail of one record by reference number, with its timeline and live location. */
  @Get('records/:ref')
  async recordDetail(@Param('ref', new ZodValidationPipe(adminLookupQuerySchema.shape.ref)) ref: string) {
    return this.service.recordDetail(ref);
  }

  @Get('orders')
  async getOrders(
    @Query(new ZodValidationPipe(adminOrdersQuerySchema)) query: AdminOrdersQuery,
  ) {
    return this.service.getOrders(query);
  }

  @Get('bookings')
  async getBookings(
    @Query(new ZodValidationPipe(adminBookingsQuerySchema)) query: AdminBookingsQuery,
  ) {
    return this.service.getBookings(query);
  }

  /** Refunds waiting for an admin to send them, oldest first (jobs and parts orders). */
  @Get('refunds-waiting')
  async refundsWaiting() {
    return { items: await this.service.refundsWaiting() };
  }

  @Post('bookings/:id/refund')
  async refundBooking(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @CurrentUser() user: AuthUserPayload,
  ) {
    return this.service.refundBooking(id, user.sub);
  }

  @Get('providers')
  async getProviders(
    @Query(new ZodValidationPipe(providerAdminQuerySchema))
    query: ProviderAdminQuery,
  ) {
    return this.service.getProviders(query.status);
  }

  @Get('providers/:id')
  async getProviderDetail(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @CurrentUser() user: AuthUserPayload,
  ) {
    return this.service.getProviderDetail(id, user.sub);
  }

  @Patch('providers/:id/verify')
  async verifyProvider(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @CurrentUser() user: AuthUserPayload,
    @Body() dto: VerifyProviderDto,
  ) {
    return this.service.verifyProvider(id, dto, user.sub);
  }

  /** Price guide: a garage's usual prices, which back the customer estimate (3+ garages needed). */
  @Get('providers/:id/prices')
  async listGaragePrices(@Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.listGaragePrices(id);
  }

  @Put('providers/:id/prices')
  async saveGaragePrice(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @CurrentUser() user: AuthUserPayload,
    @Body() dto: GaragePriceDto,
  ) {
    return this.service.saveGaragePrice(id, dto, user.sub);
  }

  @Delete('providers/:id/prices/:priceId')
  async deleteGaragePrice(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Param('priceId', new ZodValidationPipe(idParamSchema)) priceId: string,
    @CurrentUser() user: AuthUserPayload,
  ) {
    return this.service.deleteGaragePrice(id, priceId, user.sub);
  }

  @Get('escrow-ledger')
  async getEscrowLedger() {
    return this.service.getEscrowLedger();
  }

  @Get('activity-logs')
  async getActivityLogs(
    @Query(new ZodValidationPipe(adminActivityQuerySchema))
    query: AdminActivityQuery,
  ) {
    return this.service.getActivityLogs({
      action: query.action,
      cursor: query.cursor,
      limit: query.limit,
    });
  }

  @Get('activity-stats')
  async getActivityStats() {
    return this.service.getActivityStats();
  }
}
