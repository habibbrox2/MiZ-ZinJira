/**
 * MIZ Zinjira — composition root.
 *
 * All production instances use the same file-backed SQL metadata store and
 * cross-process orchestration state path. sql.js instances are never shared;
 * each operation reloads and updates the SQL snapshot under an OS file lock.
 */
import { SqlPersistence } from "./persistence.js";
import { EventHandler } from "./event-handler.js";
import { TaskManager } from "./task-manager.js";
import { TaskRecovery } from "./recovery.js";
import {
  TaskOrchestrationStore,
  defaultOrchestrationStatePath,
  defaultPersistenceDbPath,
} from "./task-orchestration-store.js";

export interface ZinjiraDependencies {
  persistence: SqlPersistence;
  events: EventHandler;
  taskManager: TaskManager;
  recovery: TaskRecovery;
  orchestrationStore?: TaskOrchestrationStore;
}

export class Zinjira {
  readonly persistence: SqlPersistence;
  readonly events: EventHandler;
  readonly taskManager: TaskManager;
  readonly recovery: TaskRecovery;
  readonly orchestrationStore?: TaskOrchestrationStore;

  constructor(deps: ZinjiraDependencies) {
    this.persistence = deps.persistence;
    this.events = deps.events;
    this.taskManager = deps.taskManager;
    this.recovery = deps.recovery;
    this.orchestrationStore = deps.orchestrationStore;
  }

  static async create(): Promise<Zinjira> {
    const statePath = defaultOrchestrationStatePath();
    const persistence = new SqlPersistence({
      dbPath: defaultPersistenceDbPath(statePath),
    });
    await persistence.init();

    const orchestrationStore = new TaskOrchestrationStore({ statePath });
    await orchestrationStore.recoverExpiredLeases();

    const events = new EventHandler();
    const taskManager = new TaskManager({
      persistence,
      events,
      orchestrationStore,
    });
    const recovery = new TaskRecovery({
      persistence,
      events,
      orchestrationStore,
      staleThreshold: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
    });

    return new Zinjira({
      persistence,
      events,
      taskManager,
      recovery,
      orchestrationStore,
    });
  }

  async shutdown(): Promise<void> {
    this.persistence.close();
  }
}
