import { prismaAdapter } from '@better-auth/prisma-adapter';
import { betterAuth } from 'better-auth';

import type { Database } from '@anyko/database';

import { type AuditWriter, record } from '../../audit';
import { rightsForRole } from '../domain/roles';
import { type AccessSession, scopeFor } from '../domain/scope';

export interface AccessOptions {
  /** Shared client owned by the composition root; access never connects or disconnects it. */
  db: Database;
  secret: string;
  baseURL: string;
  origin: string;
}

function buildAuth(options: AccessOptions, provisioning = false) {
  return betterAuth({
    database: prismaAdapter(options.db, {
      provider: 'postgresql',
      transaction: true,
    }),
    secret: options.secret,
    baseURL: options.baseURL,
    basePath: '/api/auth',
    trustedOrigins: [options.origin],
    emailAndPassword: {
      enabled: true,
      disableSignUp: !provisioning,
      autoSignIn: false,
    },
    logger: { disabled: true },
  });
}

export function createAccess(options: AccessOptions) {
  const { db } = options;
  const auth = buildAuth(options);
  return {
    handle: (request: Request) => auth.handler(request),
    // Сессия Better Auth без участий — тоже сессия: web получает пустой список и не зацикливается.
    async session(headers: Headers): Promise<AccessSession | null> {
      const session = await auth.api.getSession({ headers });
      if (!session) return null;
      const memberships = await db.membership.findMany({
        where: { userId: session.user.id },
        include: { workspace: true },
        orderBy: [{ workspace: { name: 'asc' } }, { workspaceId: 'asc' }],
      });
      return {
        user: {
          id: session.user.id,
          name: session.user.name,
          email: session.user.email,
        },
        memberships: memberships.map((membership) => ({
          workspace: {
            id: membership.workspace.id,
            name: membership.workspace.name,
          },
          rights: [...rightsForRole(membership.role)],
        })),
      };
    },
    scope: scopeFor,
  };
}

/** Explicit operator CLI only; this factory is never mounted as an HTTP handler. */
export async function provisionLocalAccess(
  options: AccessOptions & { email: string; password: string },
) {
  await provisionWorkspaceAccess(options, {
    id: 'local',
    name: 'Локальная команда',
    ownerName: 'Разработчик Anyko',
  });
}

export async function provisionProductionAccess(
  options: AccessOptions & { email: string; password: string },
) {
  await provisionWorkspaceAccess(
    { ...options, email: options.email.toLowerCase() },
    {
      id: 'production',
      name: 'Рабочая область Anyko',
      ownerName: 'Владелец Anyko',
      initialOwnerOnly: true,
    },
  );
}

async function provisionWorkspaceAccess(
  options: AccessOptions & { email: string; password: string },
  workspace: {
    id: string;
    name: string;
    ownerName: string;
    initialOwnerOnly?: boolean;
  },
) {
  const { db } = options;
  const existingOwner = workspace.initialOwnerOnly
    ? await db.membership.findFirst({
        where: { workspaceId: workspace.id, role: 'owner' },
        include: { user: true },
      })
    : null;
  if (existingOwner) {
    if (existingOwner.user.email !== options.email)
      throw new Error('INITIAL_OWNER_ALREADY_PROVISIONED');
    return;
  }
  const auth = buildAuth(options, true);
  let user = await db.user.findUnique({ where: { email: options.email } });
  if (!user) {
    const created = await auth.api.signUpEmail({
      body: {
        email: options.email,
        password: options.password,
        name: workspace.ownerName,
      },
    });
    user = await db.user.findUniqueOrThrow({
      where: { id: created.user.id },
    });
  }
  await db.anykoWorkspace.upsert({
    where: { id: workspace.id },
    create: { id: workspace.id, name: workspace.name },
    update: {},
  });
  await grantMembership(db, {
    workspaceId: workspace.id,
    userId: user.id,
    role: 'owner',
  });
}

// Выдача участия: изменение доступа и событие журнала в одной транзакции. Если запись события
// не удалась, участие не выдаётся. write подменяется только тестами, проверяющими откат.
export async function grantMembership(
  db: Pick<Database, '$transaction'>,
  grant: { workspaceId: string; userId: string; role: string },
  write: AuditWriter = record,
): Promise<void> {
  await db.$transaction(async (tx) => {
    await tx.membership.upsert({
      where: {
        workspaceId_userId: {
          workspaceId: grant.workspaceId,
          userId: grant.userId,
        },
      },
      create: {
        workspaceId: grant.workspaceId,
        userId: grant.userId,
        role: grant.role,
      },
      update: {},
    });
    await write(tx, {
      workspaceId: grant.workspaceId,
      actorId: null,
      action: 'access.membership_granted',
      target: { kind: 'user', id: grant.userId },
      data: { role: grant.role },
    });
  });
}
