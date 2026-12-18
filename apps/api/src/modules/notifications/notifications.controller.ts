import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { NotificationsService } from './notifications.service';
import { DeletePushTokenDto, RegisterPushTokenDto } from './dto/notifications.dto';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { AuthUserPayload } from '../../common/types/auth-user-payload.type';
import { idParamSchema } from '../../common/dto/id-param.schema';
import {
  CursorPaginationQuery,
  cursorPaginationSchema,
} from '../../common/dto/query.dto';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';

@Controller('notifications')
export class NotificationsController {
  constructor(private readonly service: NotificationsService) {}

  @Post('push-token')
  async registerPushToken(
    @CurrentUser() user: AuthUserPayload,
    @Body() dto: RegisterPushTokenDto,
  ) {
    return this.service.registerPushToken(user.sub, dto, user.fid);
  }

  @Delete('push-token')
  async deletePushToken(
    @CurrentUser() user: AuthUserPayload,
    @Body() dto: DeletePushTokenDto,
  ) {
    return this.service.deletePushToken(user.sub, dto.token);
  }

  @Get('unread-count')
  async getUnreadCount(@CurrentUser() user: AuthUserPayload) {
    return this.service.getUnreadCount(user.sub);
  }

  @Get()
  async getNotifications(
    @CurrentUser() user: AuthUserPayload,
    @Query(new ZodValidationPipe(cursorPaginationSchema))
    query: CursorPaginationQuery,
  ) {
    return this.service.getUserNotifications(
      user.sub,
      query.cursor,
      query.limit ?? 20,
    );
  }

  @Patch('read-all')
  async markAllAsRead(@CurrentUser() user: AuthUserPayload) {
    return this.service.markAllAsRead(user.sub);
  }

  @Patch(':id/read')
  async markAsRead(
    @CurrentUser() user: AuthUserPayload,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.service.markAsRead(user.sub, id);
  }
}
