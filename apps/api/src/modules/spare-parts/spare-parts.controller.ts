import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { SparePartsService } from './spare-parts.service';
import {
  CreateSparePartDto,
  CreateSparePartOrderDto,
  UpdateFulfillmentDto,
  UpdateSparePartDto,
  VerifySparePartOrderDto,
} from './dto/spare-parts.dto';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Viewer } from '../../common/decorators/viewer.decorator';
import { AuthUserPayload } from '../../common/types/auth-user-payload.type';
import { Roles } from '../../common/decorators/roles.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { VerifiedProviderGuard } from '../../common/guards/verified-provider.guard';
import { Throttle } from '@nestjs/throttler';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import {
  CursorPaginationQuery,
  cursorPaginationSchema,
  MyOrdersQuery,
  myOrdersQuerySchema,
  SparePartsQuery,
  sparePartsQuerySchema,
  SparePartOrderQuery,
  sparePartOrderQuerySchema,
} from '../../common/dto/query.dto';
import { idParamSchema } from '../../common/dto/id-param.schema';

@Controller('spare-parts')
export class SparePartsController {
  constructor(private readonly service: SparePartsService) {}

  @Public()
  @Get()
  async findAll(
    @Query(new ZodValidationPipe(sparePartsQuerySchema))
    query: SparePartsQuery,
    @Viewer() viewer?: AuthUserPayload,
  ) {
    return this.service.findAll({
      viewerUserId: viewer?.sub,
      search: query.search,
      make: query.make,
      model: query.model,
      condition: query.condition,
      kind: query.kind,
      cursor: query.cursor,
      limit: query.limit,
    });
  }

  @Get('mine')
  @Roles('PROVIDER', 'BOTH', 'ADMIN')
  async findMine(
    @CurrentUser() user: AuthUserPayload,
    @Query(new ZodValidationPipe(cursorPaginationSchema))
    query: CursorPaginationQuery,
  ) {
    return this.service.findMine(
      user.providerProfileId,
      user.role,
      query.cursor,
      query.limit,
    );
  }

  /** One of the dealer's own parts for editing: real stock, and hidden listings too. */
  @Get('mine/:id')
  @Roles('PROVIDER', 'BOTH', 'ADMIN')
  async findMineOne(
    @CurrentUser() user: AuthUserPayload,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.service.findMineOne(user.providerProfileId, user.role, id);
  }

  @Get('orders/my')
  @Roles('CUSTOMER', 'BOTH', 'ADMIN')
  async findMyOrders(
    @CurrentUser() user: AuthUserPayload,
    @Query(new ZodValidationPipe(myOrdersQuerySchema))
    query: MyOrdersQuery,
  ) {
    if (!user.customerProfileId) {
      throw new ForbiddenException('Customer profile required');
    }
    const page = await this.service.findMyOrders(user.customerProfileId, { cursor: query.cursor, limit: query.limit ?? 50 });
    // shortcut: app builds from before 23 Dec 2026 read a plain array (the newest 50) and send no paging
    // params; new builds always send `limit`. Drop the array once every installed build pages (after launch).
    return query.limit === undefined && !query.cursor ? page.items : page;
  }

  @Get('orders/dealer')
  @Roles('PROVIDER', 'BOTH', 'ADMIN')
  async findDealerOrders(
    @CurrentUser() user: AuthUserPayload,
    @Query(new ZodValidationPipe(sparePartOrderQuerySchema))
    query: SparePartOrderQuery,
  ) {
    if (!user.providerProfileId && user.role !== 'ADMIN') {
      throw new ForbiddenException('Provider profile required');
    }
    return this.service.findDealerOrders(user.providerProfileId || user.sub, {
      status: query.status,
      fulfillmentStatus: query.fulfillmentStatus,
      needsAction: query.needsAction,
      cursor: query.cursor,
      limit: query.limit,
    });
  }

  @Patch('orders/:orderId/fulfillment')
  @Roles('PROVIDER', 'BOTH', 'ADMIN')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  async updateFulfillment(
    @Param('orderId', new ZodValidationPipe(idParamSchema)) orderId: string,
    @CurrentUser() user: AuthUserPayload,
    @Body() dto: UpdateFulfillmentDto,
  ) {
    return this.service.updateFulfillment(orderId, user, dto);
  }

  @Get('orders/:orderId')
  @Roles('CUSTOMER', 'PROVIDER', 'BOTH', 'ADMIN')
  async findOrderDetail(
    @Param('orderId', new ZodValidationPipe(idParamSchema)) orderId: string,
    @CurrentUser() user: AuthUserPayload,
  ) {
    return this.service.findOrderDetail(orderId, {
      role: user.role,
      customerProfileId: user.customerProfileId,
      providerProfileId: user.providerProfileId,
    });
  }

  @Get(':id')
  async findOne(@Param('id', new ZodValidationPipe(idParamSchema)) id: string, @Viewer() viewer?: AuthUserPayload) {
    return this.service.findOne(id, viewer?.sub);
  }

  @Post()
  // BOTH too, like edit and delete: a verified dealer who also buys parts must be able to list.
  @Roles('PROVIDER', 'BOTH', 'ADMIN')
  @UseGuards(VerifiedProviderGuard)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async create(
    @CurrentUser() user: AuthUserPayload,
    @Body() dto: CreateSparePartDto,
  ) {
    if (!user.providerProfileId && user.role !== 'ADMIN') {
      throw new ForbiddenException('Provider profile required to list spare parts');
    }
    return this.service.create(user.providerProfileId || user.sub, dto, user.sub);
  }

  @Patch(':id')
  @Roles('PROVIDER', 'BOTH', 'ADMIN')
  @UseGuards(VerifiedProviderGuard)
  async update(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @CurrentUser() user: AuthUserPayload,
    @Body() dto: UpdateSparePartDto,
  ) {
    return this.service.update(id, user, dto);
  }

  @Delete(':id')
  @Roles('PROVIDER', 'BOTH', 'ADMIN')
  @UseGuards(VerifiedProviderGuard)
  async remove(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @CurrentUser() user: AuthUserPayload,
  ) {
    return this.service.remove(id, user);
  }

  @Post(':id/orders')
  @Roles('CUSTOMER', 'BOTH', 'ADMIN')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async createOrder(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @CurrentUser() user: AuthUserPayload,
    @Body() dto: CreateSparePartOrderDto,
  ) {
    if (!user.customerProfileId) {
      throw new ForbiddenException('Customer profile required to purchase');
    }
    return this.service.createOrder(id, user.customerProfileId, dto);
  }

  @Post('orders/:orderId/verify')
  @Roles('CUSTOMER', 'BOTH', 'ADMIN')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async verifyOrder(
    @Param('orderId', new ZodValidationPipe(idParamSchema)) orderId: string,
    @CurrentUser() user: AuthUserPayload,
    @Body() dto: VerifySparePartOrderDto,
  ) {
    return this.service.verifyOrderPayment(
      orderId,
      user.role === 'ADMIN' ? 'ADMIN' : user.customerProfileId || null,
      dto,
    );
  }

  @Post('orders/:orderId/cancel')
  @Roles('CUSTOMER', 'BOTH', 'ADMIN')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async cancelOrder(
    @Param('orderId', new ZodValidationPipe(idParamSchema)) orderId: string,
    @CurrentUser() user: AuthUserPayload,
  ) {
    return this.service.cancelOrder(
      orderId,
      user.customerProfileId || null,
      user.role === 'ADMIN',
    );
  }

  @Post('orders/:orderId/refund')
  @Roles('ADMIN')
  // An admin works through the whole refund list by hand; a second press never pays twice.
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async refundOrder(
    @CurrentUser('sub') adminId: string,
    @Param('orderId', new ZodValidationPipe(idParamSchema)) orderId: string,
  ) {
    return this.service.refundOrder(orderId, adminId);
  }
}
