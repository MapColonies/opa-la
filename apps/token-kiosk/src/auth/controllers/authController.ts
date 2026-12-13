import type { Logger } from '@map-colonies/js-logger';
import { StatusCodes } from 'http-status-codes';
import { injectable, inject } from 'tsyringe';
import type { TypedRequestHandlers } from 'token-openapi';
import { SERVICES } from '@common/constants';

/**
 * Controller for handling authentication-related endpoints
 */
@injectable()
export class AuthController {
  public constructor(@inject(SERVICES.LOGGER) private readonly logger: Logger) {}

  /**
   * Get current authenticated user information
   */
  public getCurrentUser: TypedRequestHandlers['getCurrentUser'] = async (req, res, next) => {
    try {
      // For some reason fetchUserInfo returns an error value but it actually works
      /* eslint-disable @typescript-eslint/no-unsafe-assignment */
      const extraUserInfo = await req.oidc.fetchUserInfo();
      const userInfo = { ...req.oidc.user, ...extraUserInfo };
      this.logger.info({ msg: 'User info fetched successfully', userInfo });
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      res.status(StatusCodes.OK).json(userInfo);
      /* eslint-enable @typescript-eslint/no-unsafe-assignment */
    } catch (err) {
      this.logger.error({ msg: 'Failed to fetch user info', err });
      if (typeof err === 'object' && err !== null && 'error' in err && err.error === 'invalid_token') {
        return res.status(StatusCodes.UNAUTHORIZED).json({
          message: 'Invalid or expired token',
        });
      }
      next(err);
    }
  };
}
