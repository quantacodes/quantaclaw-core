/**
 * Hetzner Deployment Tests
 */

import { describe, it, expect } from 'vitest';
import { getServerTypeForPlan } from '../provisioning/hetzner.js';

vi.mock('../db/queries-d1.js');

describe('Hetzner Deployment', () => {
  describe('getServerTypeForPlan', () => {
    it('should map plans to server types (hardware only)', () => {
      expect(getServerTypeForPlan('growth')).toBe('cx21');
      expect(getServerTypeForPlan('pro')).toBe('cx31');
      expect(getServerTypeForPlan('agency')).toBe('cx41');
      expect(getServerTypeForPlan('enterprise')).toBe('cx51');
    });

    it('should default to cx21 for unknown plans', () => {
      expect(getServerTypeForPlan('unknown')).toBe('cx21');
    });

    it('should be case insensitive', () => {
      expect(getServerTypeForPlan('PRO')).toBe('cx31');
    });
  });
});
