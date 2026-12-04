import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import {
  applyOnboarding, initialOnboarding, offerVisible, onboardingFileSchema, onboardingView,
  type InstallKind, type OnboardingAction, type OnboardingFile, type OnboardingStep, type OnboardingView,
} from '../shared/onboarding.ts';
import { writeFileAtomic } from './collector/state-store.ts';

/**
 * Per-host setup progress persisted in `<stateRoot>/onboarding.json`.
 * Existing installs (with an existing DB, remote-center config, or selected hosts) are classified
 * once on first boot and are never forced into the setup popup unless the user opens it.
 */
export class OnboardingStore {
  readonly path: string;
  private readonly now: () => Date;
  private tail: Promise<unknown> = Promise.resolve();
  private cached: OnboardingFile | null = null;
  private fallbackInstall: InstallKind = 'fresh';

  constructor(stateRoot: string, now: () => Date = () => new Date()) {
    this.path = join(stateRoot, 'onboarding.json');
    this.now = now;
  }

  /** Sets the install classification once at startup before any DB files are created. */
  init(install: InstallKind): OnboardingFile {
    this.fallbackInstall = install;
    const saved = this.load();
    if (saved) return saved;
    const file = initialOnboarding(install, this.now());
    this.write(file);
    return file;
  }

  private load(): OnboardingFile | null {
    if (this.cached) return this.cached;
    if (!existsSync(this.path)) return null;
    try {
      this.cached = onboardingFileSchema.parse(JSON.parse(readFileSync(this.path, 'utf8')));
      return this.cached;
    } catch {
      // Unreadable file: never ambush the user with a forced wizard.
      this.cached = { ...initialOnboarding('existing', this.now()), status: 'done', offerDismissed: true };
      return this.cached;
    }
  }

  private write(file: OnboardingFile): void {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    writeFileAtomic(this.path, JSON.stringify(file, null, 2) + '\n');
    this.cached = file;
  }

  private mutate(work: (file: OnboardingFile) => OnboardingFile): Promise<OnboardingFile> {
    const next = this.tail.then(() => {
      const current = this.load() ?? this.init(this.fallbackInstall);
      const updated = work(current);
      this.write(updated);
      return updated;
    });
    this.tail = next.catch(() => undefined);
    return next;
  }

  async view(): Promise<OnboardingView> {
    let file = this.load() ?? this.init(this.fallbackInstall);
    const nowMs = this.now().getTime();
    if (offerVisible(file, nowMs) && !file.offeredAt) {
      file = await this.mutate(current => ({ ...current, offeredAt: current.offeredAt ?? new Date(nowMs).toISOString() }));
    }
    return onboardingView(file, nowMs);
  }

  async act(action: OnboardingAction, step: OnboardingStep | null = null): Promise<OnboardingView> {
    const now = this.now();
    const file = await this.mutate(current => applyOnboarding(current, action, step, now));
    return onboardingView(file, now.getTime());
  }
}
