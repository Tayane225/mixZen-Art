import { describe, expect, it } from 'vitest';

import { LTX_DOCS, ltxSettings, maxSegmentSec, tierOf } from './config.ts';
import { estimateCost, PRICE_PER_SECOND_USD } from './pricing.ts';

describe('LTX limits and prices, as documented', () => {
  it('allows 20 s segments for fast at 720p/1080p and 10 s otherwise', () => {
    expect(maxSegmentSec('ltx-2-5-fast', '720p')).toBe(20);
    expect(maxSegmentSec('ltx-2-5-fast', '1080p')).toBe(20);
    expect(maxSegmentSec('ltx-2-5-fast', '1440p')).toBe(10);
    expect(maxSegmentSec('ltx-2-5-fast', '4k')).toBe(10);
    expect(maxSegmentSec('ltx-2-5-pro', '720p')).toBe(10);
  });

  it('reads the tier from the short side, so portrait sizes are recognised', () => {
    expect(tierOf('1280x720')).toBe('720p');
    expect(tierOf('1080x1920')).toBe('1080p');
    expect(tierOf('2160x3840')).toBe('4k');
    expect(tierOf('640x480')).toBeNull();
  });

  it('prices a one-minute song at 720p fast as $5.40', () => {
    const cost = estimateCost([20, 20, 20], 'ltx-2-5-fast', '720p');
    expect(cost.billedSeconds).toBe(60);
    expect(cost.costUsd).toBe(5.4);
    expect(cost.source).toBe(LTX_DOCS.pricing);
  });

  it('rounds each segment up to a whole second, the more expensive reading', () => {
    expect(estimateCost([10.2, 9.1], 'ltx-2-5-fast', '720p').billedSeconds).toBe(21);
  });

  it('uses the pro price for pro', () => {
    expect(estimateCost([10], 'ltx-2-5-pro', '1080p').costUsd).toBe(
      Math.round(10 * (PRICE_PER_SECOND_USD['ltx-2-5-pro']['1080p']) * 100) / 100,
    );
  });
});

describe('ltxSettings', () => {
  it('defaults to fast at 720p and 24 fps with no key', () => {
    const settings = ltxSettings({});
    expect(settings).toMatchObject({
      apiKey: null,
      model: 'ltx-2-5-fast',
      resolution: '1280x720',
      fps: 24,
      baseUrl: 'https://api.ltx.io',
    });
  });

  it('falls back to defaults rather than sending an invalid value to a paid API', () => {
    const settings = ltxSettings({
      LTX_VIDEO_MODEL: 'ltx-9',
      LTX_VIDEO_RESOLUTION: '999x999',
      LTX_VIDEO_FPS: '23',
      LTX_API_BASE_URL: 'http://plain-http.example',
    });
    expect(settings).toMatchObject({
      model: 'ltx-2-5-fast',
      resolution: '1280x720',
      fps: 24,
      baseUrl: 'https://api.ltx.io',
    });
  });
});
