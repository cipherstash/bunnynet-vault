import process from 'node:process'
import { Elysia, t } from 'elysia'
import { createClient } from '@libsql/client/web'
import {
  protect,
  csColumn,
  csTable,
  type Encrypted,
} from '@cipherstash/protect'

const API_KEY = process.env.API_KEY

if (!API_KEY) {
  throw new Error(
    'Please set an API_KEY in the environment variables to authenticate requests to the API.',
  )
}

const sensitiveData = csTable('sensitive_data', {
  key: csColumn('key').equality(),
  value: csColumn('value'),
})

const protectClient = await protect({
  schemas: [sensitiveData],
  workspaceCrn: process.env.CS_WORKSPACE_CRN,
  clientId: process.env.CS_CLIENT_ID,
  clientKey: process.env.CS_CLIENT_KEY,
  accessKey: process.env.CS_CLIENT_ACCESS_KEY,
})

const client = createClient({
  // biome-ignore lint/style/noNonNullAssertion: you can fix this if you want
  url: process.env.BUNNY_DATABASE_URL!,
  // biome-ignore lint/style/noNonNullAssertion: you can fix this if you want
  authToken: process.env.BUNNY_DATABASE_AUTH_TOKEN!,
})

/**
 * API endpoints
 *
 * GET /sensitive-data/ - Get a sensitive data value by key
 * POST /sensitive-data - Create a new sensitive data value
 *
 * NOTE: The security checks are extremely minimal.
 * If you are going to use this in production, you need to add a more robust authentication layer.
 */
new Elysia()
  .get('/sensitive-data', async ({ headers }) => {
    if (headers['x-api-key'] !== API_KEY) {
      return new Response('Unauthorized', { status: 401 })
    }

    const key = headers['x-key']

    if (!key) {
      return new Response('X-Key header is required', { status: 400 })
    }

    const encryptedKey = await protectClient.createSearchTerms([
      {
        table: sensitiveData,
        column: sensitiveData.key,
        value: key,
      },
    ])

    if (encryptedKey.failure) {
      return new Response('Failed to encrypt key', { status: 500 })
    }

    const encryptedSearchableKey = (encryptedKey.data[0] as Encrypted)?.hm

    if (!encryptedSearchableKey) {
      return new Response('Failed to get encrypted searchable key', {
        status: 500,
      })
    }

    const result = await client.execute(
      'SELECT value FROM sensitive_data WHERE key = ?',
      [encryptedSearchableKey],
    )

    if (!result.rows[0]?.value) {
      return new Response('Sensitive data value not found', { status: 404 })
    }

    const decryptedValue = await protectClient.decrypt(
      JSON.parse(result.rows[0].value as string) as Encrypted,
    )

    if (decryptedValue.failure) {
      return new Response('Failed to decrypt value', { status: 500 })
    }

    return new Response(decryptedValue.data as unknown as string, {
      status: 200,
    })
  })
  .post(
    '/sensitive-data',
    async ({ body, headers }) => {
      if (headers['x-api-key'] !== API_KEY) {
        return new Response('Unauthorized', { status: 401 })
      }

      const { key, value } = body

      if (!key || !value) {
        return new Response('Key and value are required', { status: 400 })
      }

      // Check if secret exists, and if so, update; else, insert.
      const existing = await client.execute(
        'SELECT value FROM sensitive_data WHERE key = ?',
        [key],
      )

      const encryptedValue = await protectClient.encryptModel(
        {
          value,
          key,
        },
        sensitiveData,
      )

      if (encryptedValue.failure) {
        return new Response('Failed to encrypt value', { status: 500 })
      }

      const encryptedUniqueKey = (encryptedValue.data.key as Encrypted)?.hm

      if (!encryptedUniqueKey) {
        return new Response('Failed to encrypted searchable key', {
          status: 500,
        })
      }

      const sql =
        existing.rows.length > 0
          ? 'UPDATE sensitive_data SET value = ? WHERE key = ?'
          : 'INSERT INTO sensitive_data (value, key) VALUES (?, ?)'

      const result = await client.execute(sql, [
        JSON.stringify(encryptedValue.data.value),
        encryptedUniqueKey,
      ])

      if (!result.lastInsertRowid && result.rowsAffected !== 1) {
        return new Response('Failed to update or insert value', {
          status: 500,
        })
      }

      return new Response(
        existing.rows.length > 0
          ? 'Updated existing data successfully'
          : 'Created new data successfully',
        {
          status: 200,
        },
      )
    },
    {
      body: t.Object({
        key: t.String(),
        value: t.String(),
      }),
    },
  )
  .listen(3000)
