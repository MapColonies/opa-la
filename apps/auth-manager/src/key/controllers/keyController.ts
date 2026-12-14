import { HttpError } from '@map-colonies/error-express-handler';
import { StatusCodes } from 'http-status-codes';
import { injectable, inject } from 'tsyringe';
import { type Logger } from '@map-colonies/js-logger';
import type { TypedRequestHandlers } from 'auth-openapi';
import { SERVICES } from '@common/constants';
import { KeyManager } from '../models/keyManager';
import { KeyNotFoundError, KeyVersionMismatchError } from '../models/errors';

@injectable()
export class KeyController {
  public constructor(
    @inject(SERVICES.LOGGER) private readonly logger: Logger,
    @inject(KeyManager) private readonly manager: KeyManager
  ) {}

  public getLatestKeys: TypedRequestHandlers['getLastestKeys'] = async (req, res) => {
    this.logger.debug('executing #getLatestKeys handler');

    const keys = await this.manager.getLatestKeys();
    return res.status(StatusCodes.OK).json(keys);
  };

  public getKeys: TypedRequestHandlers['getKeys'] = async (req, res) => {
    this.logger.debug('executing #getKeys handler');

    const keys = await this.manager.getEnvKeys(req.params.environment);
    return res.status(StatusCodes.OK).json(keys);
  };

  public getKey: TypedRequestHandlers['getSpecificKey'] = async (req, res, next) => {
    this.logger.debug('executing #getKey handler');

    try {
      const key = await this.manager.getKey(req.params.environment, req.params.version);
      return res.status(StatusCodes.OK).json(key);
    } catch (error) {
      if (error instanceof KeyNotFoundError) {
        (error as HttpError).status = StatusCodes.NOT_FOUND;
      }
      return next(error);
    }
  };

  public getLatestKey: TypedRequestHandlers['getLatestKey'] = async (req, res, next) => {
    this.logger.debug('executing #getLatestKey handler');

    try {
      const key = await this.manager.getLatestKey(req.params.environment);
      return res.status(StatusCodes.OK).json(key);
    } catch (error) {
      if (error instanceof KeyNotFoundError) {
        (error as HttpError).status = StatusCodes.NOT_FOUND;
      }
      return next(error);
    }
  };

  public upsertKey: TypedRequestHandlers['upsertKey'] = async (req, res, next) => {
    this.logger.debug('executing #upsertKey handler');

    try {
      const createdKey = await this.manager.upsertKey(req.body);

      const returnStatus = createdKey.version === 1 ? StatusCodes.CREATED : StatusCodes.OK;
      return res.status(returnStatus).json(createdKey);
    } catch (error) {
      if (error instanceof KeyVersionMismatchError) {
        (error as HttpError).status = StatusCodes.CONFLICT;
      }
      return next(error);
    }
  };
}
