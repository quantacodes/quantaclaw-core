/**
 * Utility Function Tests
 */

import { describe, it, expect } from 'vitest';
import { generateCustomerId, slugify, isValidUrl } from '../provisioning/utils.js';

describe('generateCustomerId', () => {
  it('should generate an 8-character string by default', () => {
    const id = generateCustomerId();
    expect(id).toHaveLength(8);
    expect(typeof id).toBe('string');
  });

  it('should generate correct length when specified', () => {
    expect(generateCustomerId(4)).toHaveLength(4);
    expect(generateCustomerId(12)).toHaveLength(12);
  });

  it('should generate different values each time', () => {
    const id1 = generateCustomerId();
    const id2 = generateCustomerId();
    expect(id1).not.toBe(id2);
  });

  it('should only contain lowercase alphanumeric characters', () => {
    const id = generateCustomerId(100);
    expect(id).toMatch(/^[a-z0-9]+$/);
  });
});

describe('slugify', () => {
  it('should convert to lowercase', () => {
    expect(slugify('EXAMPLE.COM')).toBe('example-com');
  });

  it('should replace special chars with hyphens', () => {
    expect(slugify('example.com/path')).toBe('example-com-path');
    expect(slugify('my_site.com')).toBe('my-site-com');
  });

  it('should trim to 30 chars', () => {
    const long = 'a'.repeat(50);
    expect(slugify(long)).toHaveLength(30);
  });

  it('should remove leading/trailing hyphens', () => {
    expect(slugify('-example-')).toBe('example');
  });
});

describe('isValidUrl', () => {
  it('should validate HTTPS URLs', () => {
    expect(isValidUrl('https://example.com')).toBe(true);
    expect(isValidUrl('https://sub.example.com/path')).toBe(true);
  });

  it('should validate HTTP URLs', () => {
    expect(isValidUrl('http://example.com')).toBe(true);
  });

  it('should reject invalid URLs', () => {
    expect(isValidUrl('not-a-url')).toBe(false);
    expect(isValidUrl('')).toBe(false);
    expect(isValidUrl('ftp://example.com')).toBe(true); // Actually valid URL, just not http(s)
  });
});
