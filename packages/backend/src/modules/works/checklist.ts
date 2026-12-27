import { z } from 'zod';

const findingSchema = z.object({
  requirementKey: z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u),
  documentId: z.uuid(),
  ocrRevision: z.number().int().positive(),
  uploadGroupId: z.string().regex(/^\d+$/u).nullable(),
  page: z.number().int().positive().optional(),
  block: z.number().int().positive().optional(),
  fragmentId: z
    .string()
    .regex(/^[a-z][a-z0-9.]{0,63}$/u)
    .optional(),
});

export type ChecklistFinding = z.infer<typeof findingSchema>;

export function readChecklistFindings(input: unknown): ChecklistFinding[] {
  if (!Array.isArray(input)) return [];
  return input.slice(0, 100).flatMap((item: unknown) => {
    const finding = findingSchema.safeParse(item);
    return finding.success ? [finding.data] : [];
  });
}

export interface ChecklistRequirement {
  key: string;
  documentKind: string;
  label: string;
  applicability: 'usual' | 'conditional';
}

type SourceStatus = 'confirmed' | 'found' | 'review';

export interface ChecklistLink {
  requirementKey: string;
  documentId: string;
  ocrRevision: number | null;
  decision: SourceStatus | 'rejected';
  quote: string | null;
  page: number | null;
}

type ChecklistSource = Pick<ChecklistLink, 'documentId' | 'quote' | 'page'> & {
  status: SourceStatus;
  fragmentId?: string;
  block?: number;
  revision?: number;
};

export interface ChecklistItem extends ChecklistRequirement {
  status: SourceStatus | 'missing' | 'clarify';
  sources: ChecklistSource[];
}

export function projectChecklist(
  requirements: readonly ChecklistRequirement[],
  links: readonly ChecklistLink[],
  attached: readonly {
    id: string;
    deleted: boolean;
    ocrRevision: number | null;
    uploadGroupId?: string | null;
  }[],
  findings: readonly ChecklistFinding[] = [],
): ChecklistItem[] {
  const active = new Map(
    attached.filter(({ deleted }) => !deleted).map((row) => [row.id, row]),
  );
  const items = new Map<string, ChecklistItem>();
  for (const requirement of requirements) {
    if (items.has(requirement.key)) continue;
    items.set(requirement.key, {
      ...requirement,
      status:
        requirement.applicability === 'conditional' ? 'clarify' : 'missing',
      sources: [],
    });
  }
  for (const link of links) {
    const document = active.get(link.documentId);
    const item = items.get(link.requirementKey);
    if (!document || !item || link.decision === 'rejected') continue;
    const current = document.ocrRevision === link.ocrRevision;
    item.sources.push({
      documentId: link.documentId,
      status: current ? link.decision : 'review',
      page: current ? link.page : null,
      quote: current ? link.quote : null,
    });
  }
  const projected = new Set<string>();
  for (const {
    requirementKey,
    documentId,
    ocrRevision,
    uploadGroupId,
    page,
    block,
    fragmentId,
  } of findings) {
    const item = items.get(requirementKey);
    const document = active.get(documentId);
    const identity = JSON.stringify([
      requirementKey,
      documentId,
      page,
      fragmentId,
    ]);
    if (
      !item ||
      document?.ocrRevision !== ocrRevision ||
      (document.uploadGroupId ?? null) !== uploadGroupId ||
      projected.has(identity) ||
      (!fragmentId &&
        item.sources.some(
          (source) =>
            source.documentId === documentId &&
            source.status !== 'review' &&
            source.page === (page ?? null) &&
            !source.fragmentId,
        )) ||
      links.some(
        (link) =>
          link.requirementKey === requirementKey &&
          link.documentId === documentId &&
          link.ocrRevision === ocrRevision &&
          link.decision === 'rejected',
      )
    )
      continue;
    projected.add(identity);
    item.sources.push({
      documentId,
      status: 'found',
      page: page ?? null,
      quote: null,
      revision: ocrRevision,
      ...(fragmentId && { fragmentId }),
      ...(block && { block }),
    });
  }
  const statusPriority = ['confirmed', 'found', 'review'] as const;
  for (const item of items.values())
    item.status =
      statusPriority.find((status) =>
        item.sources.some((source) => source.status === status),
      ) ?? item.status;
  return [...items.values()];
}
