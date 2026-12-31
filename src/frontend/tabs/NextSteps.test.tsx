/// <reference types="bun" />
import { expect, it } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'

import type { RuntimeConfigSnapshot } from '../../types/hydrabase'

import { NextStepsTab } from './NextSteps'

const ignore = () => undefined

// The dashboard can be connected to a node of another version, which may not know every group of settings.
it('shows the steps when the node sends no node settings', () => {
  const runtimeConfig = { active: {}, configurableEnvVars: [], desired: {}, envLockedPaths: [], liveUpdatePaths: [], pendingRestartPaths: [] } as unknown as RuntimeConfigSnapshot
  const markup = renderToStaticMarkup(<NextStepsTab onOpenMessages={ignore} onOpenPeers={ignore} onOpenSearch={ignore} onOpenSettings={ignore} peers={[]} runtimeConfig={runtimeConfig} stats={null} />)
  for (const title of ['Set Your Username', 'Personalize Your Bio', 'Point a Domain to Your Node']) expect(markup).toContain(title)
  expect(markup).toContain('5 pending')
})
