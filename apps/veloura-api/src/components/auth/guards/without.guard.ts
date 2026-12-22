import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { AuthService } from '../auth.service';
import { authenticateRequest, requestFor } from './request-auth';

@Injectable()
export class WithoutGuard implements CanActivate {
  constructor(private authService: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = requestFor(context);
    if (!request) return false;
    if (!request.headers?.authorization) {
      request.user = null;
      return true;
    }
    try {
      await authenticateRequest(context, this.authService);
    } catch (error) {
      if (!(error instanceof UnauthorizedException)) throw error;
      // Public catalog remains usable when a client's cached token has expired.
      request.user = null;
    }
    return true;
  }
}
