#!/usr/bin/env node
import { main } from '../src/cli.mjs'

const controller = new AbortController()
for (const name of ['SIGINT', 'SIGTERM']) process.once(name, () => controller.abort())
process.exitCode = await main(process.argv.slice(2), { signal: controller.signal })
