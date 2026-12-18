/** Test-only values for the api's service token and the owner's Directus user id (nuoikenh#87). */
export const TEST_SERVICE_TOKEN = 'test-only-api-service-token-not-a-secret';
export const OWNER_ID = '7d0c3b52-4b1e-4c43-9a8e-2f6a1d9e0b11';

/** The headers the Directus extension sends: the token and the signed-in owner as `X-Actor`. */
export const asOwner = (actor = OWNER_ID) => ({ authorization: `Bearer ${TEST_SERVICE_TOKEN}`, 'x-actor': actor });
