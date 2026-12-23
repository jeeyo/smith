import { Response, Router } from 'express';
import { teamPresets, TeamPresetError } from '../team-presets.ts';

export const teamPresetsRouter = Router();

function answer(res: Response, status: number, run: () => unknown) {
  try { res.status(status).json(run()); }
  catch (err: any) { res.status(err instanceof TeamPresetError ? err.status : 500).json({ error: err.message }); }
}

teamPresetsRouter.get('/teams', (_req, res) => answer(res, 200, () => ({ teams: teamPresets.list() })));
teamPresetsRouter.post('/teams', (req, res) => answer(res, 201, () => teamPresets.create(req.body)));
teamPresetsRouter.put('/teams/:id', (req, res) => answer(res, 200, () => teamPresets.update(req.params.id, req.body || {})));
teamPresetsRouter.delete('/teams/:id', (req, res) => answer(res, 200, () => { teamPresets.remove(req.params.id); return { status: 'deleted', id: req.params.id }; }));
