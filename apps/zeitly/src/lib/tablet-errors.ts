import { fail } from './api';

export const notConnected = () => fail(401, 'Dieses Tablet ist nicht mehr verbunden.', { code: 'not_connected' });
