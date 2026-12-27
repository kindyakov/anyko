import type { createAccess } from '@anyko/backend/access';
import type { ConnectionSettingsApi } from '@anyko/backend/connections';
import type { DocumentsModule } from '@anyko/backend/documents';
import type {
  WorkGeneration,
  WorkIntake,
  WorkReview,
  WorkViews,
} from '@anyko/backend/workflows';
import type { WorksModule } from '@anyko/backend/works';

import type { DocumentHttpOptions } from '../../src/http/routes/documents';
import type { WorkHttpOptions } from '../../src/http/routes/works';

import { memoryIdempotency } from './memory-idempotency';

// Тесты описаний не исполняют сценарии: маршруты регистрируются без вызова зависимостей.
// Заглушки только повторяют форму типов; если маршрут всё же вызван, тест падает явно.
const unused = (): never => {
  throw new Error('UNUSED_IN_ROUTE_REGISTRATION_TEST');
};

export function stubHttpOptions(): {
  documentHttp: DocumentHttpOptions;
  workHttp: WorkHttpOptions;
} {
  const access: ReturnType<typeof createAccess> = {
    handle: unused,
    session: unused,
    scope: unused,
  };
  const documents: DocumentsModule = {
    commands: { upload: unused, remove: unused, retry: unused },
    queries: {
      list: unused,
      pendingDeletions: unused,
      get: unused,
      result: unused,
      source: unused,
      image: unused,
      deletion: unused,
      deletions: unused,
      deletionImpact: unused,
    },
    internal: {
      commands: { upload: unused, remove: unused, retry: unused },
      queries: {
        get: unused,
        result: unused,
        fragment: unused,
        source: unused,
        image: unused,
        analysis: unused,
        analysisSource: unused,
      },
    },
  };
  const works: WorksModule = {
    internal: {
      get: unused,
      documents: unused,
      checklistLinks: unused,
      checklistFindings: unused,
      saveChecklistFindings: unused,
      saveChecklistLink: unused,
      worksForDocument: unused,
      pinPending: unused,
      updateRecognition: unused,
      removeSource: unused,
      closeOpenUploadGroup: unused,
      pendingUploadWorks: unused,
      pendingUploadCount: unused,
      readyUploadGroup: unused,
      dispatchUploadGroup: unused,
      unlinkPendingUpload: unused,
      notifyDocumentChanged: unused,
      dirty: unused,
      touch: unused,
      lockRevision: unused,
      preserveDefaultDocumentDate: unused,
      event: unused,
      detachDeleted: unused,
      deletion: unused,
      requestDeletion: unused,
      pendingDeletions: unused,
      prepareDeletion: unused,
      failDeletion: unused,
      finishDeletion: unused,
    },
    commands: {
      create: unused,
      rename: unused,
      attachDocuments: unused,
    },
    queries: {
      list: unused,
      find: unused,
      sources: unused,
      activeDocument: unused,
      cursor: unused,
      events: unused,
    },
    in: unused,
  };
  const views: WorkViews = {
    packages: unused,
    get: unused,
    checklist: unused,
    agentHistory: unused,
    listAgentHistoryRuns: unused,
    source: unused,
    image: unused,
    result: unused,
    fragment: unused,
  };
  const intake: WorkIntake = {
    createWork: unused,
    uploadDocument: unused,
    attachDocuments: unused,
    removeDocument: unused,
    removalImpact: unused,
    updateRecognition: unused,
    analyzeWork: unused,
  };
  const review: WorkReview = {
    editValues: unused,
    restoreField: unused,
    confirmFacts: unused,
    revisions: unused,
    comparePackage: unused,
    upgradePackage: unused,
    restoreRevision: unused,
    resolveQuestion: unused,
    lookupPostalCode: unused,
    editChecklistLink: unused,
  };
  const generation: WorkGeneration = {
    startGeneration: unused,
    downloadResult: unused,
  };
  const settings: ConnectionSettingsApi = {
    current: unused,
    save: unused,
    revoke: unused,
  };
  const origin = 'http://localhost:3000';
  const documentHttp = {
    documents,
    access,
    origin,
    idempotency: memoryIdempotency(),
  };
  return {
    documentHttp,
    workHttp: {
      ...documentHttp,
      works,
      views,
      subscribeEvents: () => () => {},
      chat: {
        list: unused,
        send: unused,
        progress: undefined,
        progressRun: undefined,
      },
      intake,
      lifecycle: { stop: unused, resume: unused },
      deletion: { request: unused, status: unused, pending: unused },
      review,
      generation,
      settings,
    },
  };
}
