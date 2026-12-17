import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateRobotsRules,
  parseRobotsTxt,
  selectMatchingRules,
  USER_AGENT_TOKEN
} from '../src/services/robotsPolicyService.js';

describe('RFC 9309 robots.txt User-agent Group Merging & Matching Regression Tests', () => {
  it('combines multiple matching User-agent groups even when separated by other User-agent groups', () => {
    const robotsTxt = `
      User-agent: ${USER_AGENT_TOKEN}
      Disallow: /private-a/

      User-agent: other-crawler
      Disallow: /other-only/

      User-agent: ${USER_AGENT_TOKEN}
      Disallow: /private-b/
      Allow: /private-a/public-ok

      User-agent: *
      Disallow: /wildcard-only/
    `;

    const parsed = parseRobotsTxt(robotsTxt);
    const rules = selectMatchingRules(parsed, USER_AGENT_TOKEN);

    assert.ok(Array.isArray(rules));
    assert.equal(rules.length, 3);

    // Both separated specific groups must be enforced
    assert.equal(evaluateRobotsRules(parsed, '/private-a/secret').allowed, false);
    assert.equal(evaluateRobotsRules(parsed, '/private-b/secret').allowed, false);
    assert.equal(evaluateRobotsRules(parsed, '/private-a/public-ok').allowed, true);

    // Other crawler and wildcard rules must NOT bleed into specific matching groups
    assert.equal(evaluateRobotsRules(parsed, '/other-only/page').allowed, true);
    assert.equal(evaluateRobotsRules(parsed, '/wildcard-only/page').allowed, true);
  });

  it('allows an empty specific matching User-agent group to override wildcard Disallow rules per RFC 9309', () => {
    const robotsTxt = `
      User-agent: *
      Disallow: /

      User-agent: ${USER_AGENT_TOKEN}
    `;

    const parsed = parseRobotsTxt(robotsTxt);
    const rules = selectMatchingRules(parsed, USER_AGENT_TOKEN);

    assert.ok(Array.isArray(rules));
    assert.equal(rules.length, 0);
    assert.equal(evaluateRobotsRules(parsed, '/any-page').allowed, true);
  });

  it('prefers the longest matching User-agent product token and avoids false prefix matches', () => {
    const robotsTxt = `
      User-agent: compintel
      Disallow: /short-match/

      User-agent: ${USER_AGENT_TOKEN}
      Disallow: /exact-match/

      User-agent: ${USER_AGENT_TOKEN}-v2
      Disallow: /wrong-longer-agent/
    `;

    const parsed = parseRobotsTxt(robotsTxt);

    assert.equal(evaluateRobotsRules(parsed, '/exact-match/page').allowed, false);
    assert.equal(evaluateRobotsRules(parsed, '/short-match/page').allowed, true);
    assert.equal(evaluateRobotsRules(parsed, '/wrong-longer-agent/page').allowed, true);
  });
});
