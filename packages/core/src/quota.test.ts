import { describe, expect, it } from 'vitest';
import { assertWithinQuota } from '#quota.ts';
import { QuotaExceededError } from '#errors.ts';

const limits = { dailyJobs: 20, accountGpuMinutes: 500 };

describe('assertWithinQuota', () => {
  it('permits a user below both limits', () => {
    expect(() => assertWithinQuota({ jobsToday: 3, accountGpuMinutesUsed: 10 }, limits)).not.toThrow();
  });

  it('permits a user exactly at the limit minus one', () => {
    expect(() => assertWithinQuota({ jobsToday: 19, accountGpuMinutesUsed: 10 }, limits)).not.toThrow();
  });

  it('rejects a user who has reached the daily job limit', () => {
    expect(() => assertWithinQuota({ jobsToday: 20, accountGpuMinutesUsed: 10 }, limits)).toThrow(
      QuotaExceededError,
    );
  });

  it('rejects when the account GPU ceiling is reached, regardless of the user', () => {
    expect(() => assertWithinQuota({ jobsToday: 0, accountGpuMinutesUsed: 500 }, limits)).toThrow(
      QuotaExceededError,
    );
  });

  it('names which limit was hit', () => {
    expect(() => assertWithinQuota({ jobsToday: 20, accountGpuMinutesUsed: 0 }, limits)).toThrow(
      /daily job limit/,
    );
    expect(() => assertWithinQuota({ jobsToday: 0, accountGpuMinutesUsed: 500 }, limits)).toThrow(
      /GPU minute/,
    );
  });
});
