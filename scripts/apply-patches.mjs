import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'

// Payload's collection REST endpoint respects locks by default, but its global
// REST endpoint leaves overrideLock undefined (the operation defaults to true).
// Keep ordinary global writes consistent with the editor's active lock.
const globalUpdatePath = resolve('node_modules/payload/dist/globals/endpoints/update.js')
if (existsSync(globalUpdatePath)) {
  const marker = '// RC1-GLOBAL-REST-LOCK-PATCH'
  const content = readFileSync(globalUpdatePath, 'utf8')
  if (!content.includes(marker)) {
    const target = '        globalConfig,\n'
    if (!content.includes(target)) throw new Error('Payload global REST lock patch target changed.')
    writeFileSync(
      globalUpdatePath,
      `${marker}\n${content.replace(target, `${target}        overrideLock: false,\n`)}`,
      'utf8',
    )
    console.log('Applied ordinary global REST document-lock enforcement patch.')
  }
}

const getIsLockedPath = resolve('node_modules/@payloadcms/next/dist/views/Document/getIsLocked.js')

if (existsSync(getIsLockedPath)) {
  const content = readFileSync(getIsLockedPath, 'utf8')
  const marker = '// RC08D-01-LOCK-OWNER-PROJECTION-PATCH'

  if (!content.includes(marker)) {
    const fullPatchedContent = `${marker}
import { sanitizeID } from '@payloadcms/ui/shared';
import { extractID } from 'payload/shared';

export const getIsLocked = async ({
  id,
  collectionConfig,
  globalConfig,
  isEditing,
  req,
}) => {
  try {
    const entityConfig = collectionConfig || globalConfig;
    const entityHasLockingEnabled =
      entityConfig?.lockDocuments !== undefined ? entityConfig?.lockDocuments : true;

    // Check if the locked-documents collection exists
    if (!req?.payload?.collections?.['payload-locked-documents']) {
      return {
        isLocked: false,
      };
    }

    if (!entityHasLockingEnabled || !isEditing) {
      return {
        isLocked: false,
      };
    }

    const where = {};
    const lockDurationDefault = 300; // Default 5 minutes in seconds
    const lockDuration =
      typeof entityConfig.lockDocuments === 'object'
        ? entityConfig.lockDocuments.duration
        : lockDurationDefault;
    const lockDurationInMilliseconds = lockDuration * 1000;
    const now = new Date().getTime();

    if (globalConfig) {
      where.and = [
        {
          globalSlug: {
            equals: globalConfig.slug,
          },
        },
        {
          updatedAt: {
            greater_than: new Date(now - lockDurationInMilliseconds),
          },
        },
      ];
    } else {
      where.and = [
        {
          'document.value': {
            equals: sanitizeID(id),
          },
        },
        {
          'document.relationTo': {
            equals: collectionConfig.slug,
          },
        },
        {
          updatedAt: {
            greater_than: new Date(now - lockDurationInMilliseconds),
          },
        },
      ];
    }

    const { docs } = await req.payload.find({
      collection: 'payload-locked-documents',
      depth: 1,
      overrideAccess: false,
      req,
      where,
    });

    if (docs && docs.length > 0) {
      const lockDoc = docs[0];
      const parsedTime = new Date(lockDoc.updatedAt).getTime();
      const lastUpdateTime = Number.isNaN(parsedTime) ? now : parsedTime;

      // Extract user object and ID across polymorphic, monomorphic, populated, and unpopulated shapes
      const extractOwnerInfo = (rawUser) => {
        let userObj = undefined;
        let ownerId = undefined;

        if (rawUser && typeof rawUser === 'object') {
          if ('value' in rawUser) {
            if (rawUser.value && typeof rawUser.value === 'object') {
              userObj = rawUser.value;
              ownerId = rawUser.value.id;
            } else if (rawUser.value !== null && rawUser.value !== undefined) {
              ownerId = rawUser.value;
            }
          } else if ('id' in rawUser && rawUser.id) {
            userObj = rawUser;
            ownerId = rawUser.id;
          }
        } else if (typeof rawUser === 'string' || typeof rawUser === 'number') {
          ownerId = rawUser;
        }

        return { userObj, ownerId };
      };

      let { userObj, ownerId } = extractOwnerInfo(lockDoc.user);

      // If ownerId is missing or userObj is not populated, attempt fallback lookup with overrideAccess: true
      if (!ownerId || !userObj || !userObj.email) {
        try {
          const fullLock = await req.payload.findByID({
            collection: 'payload-locked-documents',
            id: lockDoc.id,
            depth: 1,
            overrideAccess: true,
            req,
          });
          const fallback = extractOwnerInfo(fullLock?.user);
          userObj = userObj ?? fallback.userObj;
          ownerId = ownerId ?? fallback.ownerId;
        } catch {
          // Non-fatal
        }
      }

      // If ownerId is resolved but userObj is still not populated, hydrate user object from 'users'
      if (ownerId && (!userObj || typeof userObj !== 'object')) {
        try {
          const hydratedUser = await req.payload.findByID({
            collection: 'users',
            id: ownerId,
            depth: 0,
            overrideAccess: true,
            req,
          });
          if (hydratedUser) {
            userObj = hydratedUser;
          }
        } catch {
          // Non-fatal
        }
      }

      // Malformed or missing lock owner fails safely without blanking the editor
      if (!ownerId) {
        return {
          currentEditor: null,
          isLocked: false,
          lastUpdateTime,
        };
      }

      const currentUserId = req?.user?.id;
      const isCurrentEditor = currentUserId && String(ownerId) === String(currentUserId);

      if (!isCurrentEditor) {
        return {
          currentEditor: userObj ?? { id: ownerId },
          isLocked: true,
          lastUpdateTime,
        };
      }

      return {
        currentEditor: userObj ?? req?.user,
        isLocked: false,
        lastUpdateTime,
      };
    }

    return {
      isLocked: false,
    };
  } catch (err) {
    req?.payload?.logger?.error?.({
      err,
      msg: 'Document locking inspection encountered a non-fatal error; defaulting to unlocked state',
    });
    return {
      isLocked: false,
    };
  }
};
`
    writeFileSync(getIsLockedPath, fullPatchedContent, 'utf8')
    console.log('Applied RC08D-01 patch to getIsLocked.js')
  }
}

// Payload 3.90.2 checks out one client on pool startup and never releases
// it; DATABASE_POOL_MAX=1 leaves no connection for even SELECT 1. pg removes
// broken idle clients itself. Put the handler on the pool and release the
// startup probe, so the next query can acquire a healthy connection.
const postgresConnectPath = resolve('node_modules/@payloadcms/db-postgres/dist/connect.js')
if (existsSync(postgresConnectPath)) {
  const marker = '// RENEGADE-PAYLOAD-POSTGRES-POOL-PROBE'
  const content = readFileSync(postgresConnectPath, 'utf8')
  const version = JSON.parse(
    readFileSync(resolve('node_modules/@payloadcms/db-postgres/package.json'), 'utf8'),
  ).version
  if (version !== '3.90.2')
    throw new Error('Payload PostgreSQL pool patch needs review for this adapter version.')
  if (!content.includes(marker)) {
    const target = `const connectWithReconnect = async function({ adapter, pool, reconnect = false }) {
    let result;
    if (!reconnect) {
        result = await pool.connect();
    } else {
        try {
            result = await pool.connect();
        } catch (ignore) {
            setTimeout(()=>{
                adapter.payload.logger.info('Reconnecting to postgres');
                void connectWithReconnect({
                    adapter,
                    pool,
                    reconnect: true
                });
            }, 1000);
        }
    }
    if (!result) {
        return;
    }
    result.prependListener('error', (err)=>{
        try {
            if (err.code === 'ECONNRESET') {
                void connectWithReconnect({
                    adapter,
                    pool,
                    reconnect: true
                });
            }
        } catch (ignore) {
        // swallow error
        }
    });
};
`
    const replacement = `${marker}
const connectWithReconnect = async function({ adapter, pool }) {
    pool.on('error', () => {
        adapter.payload.logger.warn('Idle PostgreSQL connection failed; the pool will replace it.');
    });
    const client = await pool.connect();
    client.release();
};
`
    if (!content.includes(target)) throw new Error('Payload PostgreSQL pool patch target changed.')
    writeFileSync(postgresConnectPath, content.replace(target, replacement), 'utf8')
    console.log('Applied Payload PostgreSQL startup pool probe patch.')
  }
}
