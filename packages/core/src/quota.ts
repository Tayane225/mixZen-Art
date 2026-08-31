import { QuotaExceededError } from '#errors.ts';

export interface Usage {
  jobsToday: number;
  accountGpuMinutesUsed: number;
}

export interface Limits {
  dailyJobs: number;
  accountGpuMinutes: number;
}

/** Enforced BEFORE spawning a Modal call — after spawn the GPU is already paid for. */
export function assertWithinQuota(usage: Usage, limits: Limits): void {
  if (usage.jobsToday >= limits.dailyJobs) {
    throw new QuotaExceededError(
      `daily job limit reached (${usage.jobsToday}/${limits.dailyJobs})`,
    );
  }
  if (usage.accountGpuMinutesUsed >= limits.accountGpuMinutes) {
    throw new QuotaExceededError(
      `account GPU minute ceiling reached (${usage.accountGpuMinutesUsed}/${limits.accountGpuMinutes})`,
    );
  }
}
