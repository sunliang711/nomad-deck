import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { flattenPlanDiff } from '../src/lib/planDiff.ts';

describe('flattenPlanDiff', () => {
  it('flattens nested job, group and task changes and skips unchanged fields', () => {
    const diff = {
      Type: 'Edited',
      Fields: [{ Name: 'Priority', Type: 'Edited', Old: '50', New: '60' }, { Name: 'Region', Type: 'None', Old: 'global', New: 'global' }],
      TaskGroups: [
        {
          Name: 'app',
          Type: 'Edited',
          Updates: { 'in-place update': 2, create: 1 },
          Fields: [{ Name: 'Count', Type: 'Edited', Old: '2', New: '3' }],
          Tasks: [
            {
              Name: 'web',
              Type: 'Edited',
              Objects: [{ Name: 'Config', Type: 'Edited', Fields: [{ Name: 'image', Type: 'Edited', Old: 'nginx:1', New: 'nginx:2' }] }],
            },
          ],
        },
      ],
    };
    const { rows, groups } = flattenPlanDiff(diff);
    assert.deepEqual(rows.map((r) => r.path), ['Priority', 'app.Count', 'app.web.Config.image']);
    assert.deepEqual(groups, [{ group: 'app', updates: { 'in-place update': 2, create: 1 } }]);
  });
});
