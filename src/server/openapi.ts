// The REST surface, as shown at /api/docs. Management MCP is /mcp; peer-authenticated board MCP is /mcp/board.
export const openApiSpec = {
  "openapi": "3.0.3",
  "info": {
    "title": "Smith API",
    "version": "2.0.0",
    "description": "Smith: a leaderless team of coding agents working on a shared board."
  },
  "servers": [
    {
      "url": "/api/v1",
      "description": "Smith API v1"
    }
  ],
  "paths": {
    "/health": {
      "get": {
        "summary": "Server liveness and agent CLI health",
        "responses": {
          "200": {
            "description": "OK"
          }
        }
      }
    },
    "/system/info": {
      "get": {
        "summary": "Version, platform and supported harnesses",
        "responses": {
          "200": {
            "description": "OK"
          }
        }
      }
    },
    "/system/agents/status": {
      "get": {
        "summary": "Health of each agent CLI; ?refresh=true re-probes",
        "responses": {
          "200": {
            "description": "OK"
          }
        }
      }
    },
    "/system/models": {
      "get": {
        "summary": "Models discovered per harness",
        "responses": {
          "200": {
            "description": "OK"
          }
        }
      }
    },
    "/system/models/refresh": {
      "post": {
        "summary": "Re-discover models",
        "responses": {
          "200": {
            "description": "OK"
          }
        }
      }
    },
    "/system/config": {
      "get": {
        "summary": "App configuration",
        "responses": {
          "200": {
            "description": "OK"
          }
        }
      },
      "put": {
        "summary": "Save app configuration",
        "responses": {
          "200": {
            "description": "OK"
          }
        }
      }
    },
    "/system/config/probe-binary": {
      "post": {
        "summary": "Check that a binary exists on disk or on PATH",
        "responses": {
          "200": {
            "description": "OK"
          }
        }
      }
    },
    "/system/pty": {
      "get": {
        "summary": "The in-app terminals that are open",
        "responses": {
          "200": {
            "description": "OK"
          }
        }
      }
    },
    "/system/pty/create": {
      "post": {
        "summary": "Start an in-app terminal in `cwd`; `run` is a command to start with",
        "responses": {
          "200": {
            "description": "OK"
          }
        }
      }
    },
    "/system/pty/{ptyId}": {
      "delete": {
        "summary": "Stop an in-app terminal",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "ptyId",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/customizations": {
      "get": {
        "summary": "Skills and MCP servers added in Smith",
        "responses": {
          "200": {
            "description": "OK"
          }
        }
      }
    },
    "/board/tools": {
      "get": {
        "summary": "The board tools peers can call",
        "responses": {
          "200": {
            "description": "OK"
          }
        }
      }
    },
    "/sessions": {
      "get": {
        "summary": "List sessions",
        "responses": {
          "200": {
            "description": "OK"
          }
        }
      },
      "post": {
        "summary": "Create a session with an isolated git worktree and a team of workers",
        "requestBody": { "required": true, "content": { "application/json": { "schema": { "type": "object", "required": ["name", "repoPath"], "properties": {
          "name": { "type": "string" },
          "repoPath": { "type": "string" },
          "branch": { "type": "string", "description": "An existing branch to continue on; finished cards are committed straight to it. Without it the session gets a new branch from baseBranch" },
          "baseBranch": { "type": "string", "description": "What a new branch starts from (default: the one checked out), or what an existing one is compared with (default: the main branch)" },
          "team": { "type": "string", "description": "Id or name of a saved team" },
          "agents": { "type": "array", "items": { "type": "object" } },
          "reviewMode": { "type": "string", "enum": ["fast", "normal", "thorough"] },
          "macroGoal": { "type": "string" }
        } } } } },
        "responses": {
          "201": { "description": "The session" },
          "400": { "description": "Unknown repository, branch or team, or a branch that is checked out elsewhere" }
        }
      }
    },
    "/sessions/batch-delete": {
      "post": {
        "summary": "Delete several sessions",
        "responses": {
          "200": {
            "description": "OK"
          }
        }
      }
    },
    "/sessions/{id}": {
      "get": {
        "summary": "One session",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      },
      "delete": {
        "summary": "Delete a session, its worktrees and its board",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/sessions/{id}/agents": {
      "put": {
        "summary": "Replace the session workers",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/sessions/{id}/chat": {
      "get": {
        "summary": "The session conversation (?download=1 sends it as a JSON file)",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/sessions/{id}/goal": {
      "post": {
        "summary": "Send user input: talk to a worker by tagging it (@claude-1), start a goal, answer the team, resume, or add a card. Body: goal, mode (build, plan, goal or ask), file ({name, text}), and with mode goal: until ({checks, protect, rounds, minutes}), the commands that must succeed and the limits",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/sessions/{id}/goal/stop": {
      "post": {
        "summary": "End a paused goal of Goal mode before its checks pass. Finished work stays on the branch",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/sessions/{id}/plan/start": {
      "post": {
        "summary": "Approve the draft plan and start implementing it",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/sessions/{id}/plan/stop": {
      "post": {
        "summary": "Leave plan mode without building",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/sessions/{id}/board": {
      "get": {
        "summary": "The board, its change log and agent turns",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/sessions/{id}/board/settings": {
      "put": {
        "summary": "Set the review mode (fast, normal, thorough), and limits.reviewLines and limits.reviewFiles, above which Normal mode reviews a card",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/sessions/{id}/board/pause": {
      "post": {
        "summary": "Pause the goal",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/sessions/{id}/board/resume": {
      "post": {
        "summary": "Resume a paused goal",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/sessions/{id}/board/turns/{turnId}/cancel": {
      "post": {
        "summary": "Cancel a running turn. The card it was working on waits for the user's answer",
        "responses": { "200": { "description": "OK" }, "404": { "description": "No such turn is running" } },
        "parameters": [
          { "name": "id", "in": "path", "required": true, "schema": { "type": "string" } },
          { "name": "turnId", "in": "path", "required": true, "schema": { "type": "string" } }
        ]
      }
    },
    "/sessions/{id}/board/reviews/waive": {
      "post": {
        "summary": "Merge finished work without the review that nobody can do now",
        "responses": { "200": { "description": "OK" }, "400": { "description": "No such review is waiting" } },
        "parameters": [{ "name": "id", "in": "path", "required": true, "schema": { "type": "string" } }]
      }
    },
    "/sessions/{id}/board/cards/{cardId}": {
      "put": {
        "summary": "Change an open card as the user",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "cardId",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/sessions/{id}/board/cards/{cardId}/answer": {
      "post": {
        "summary": "Answer a card that is waiting for the user",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "cardId",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/sessions/{id}/customizations": {
      "get": {
        "summary": "What is off in the CLIs, and the skills and MCP servers added in Smith",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      },
      "put": {
        "summary": "Update what is off in the CLIs, and the skills and MCP servers added in Smith",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/sessions/{id}/cost": {
      "get": {
        "summary": "Token usage and estimated cost for the session",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/sessions/{id}/worktree": {
      "get": {
        "summary": "Session worktree status",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/sessions/{id}/worktree/diff": {
      "get": {
        "summary": "Uncommitted diff of the session worktree",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/sessions/{id}/worktree/summary": {
      "get": {
        "summary": "Per-file change summary against the base branch",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/sessions/{id}/worktree/changes": {
      "get": {
        "summary": "Files changed on the session branch, or by one turn",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "turn",
            "in": "query",
            "required": false,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/sessions/{id}/worktree/changes/patch": {
      "get": {
        "summary": "Diff of one file between two trees named by /worktree/changes",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "from",
            "in": "query",
            "required": true,
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "to",
            "in": "query",
            "required": true,
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "path",
            "in": "query",
            "required": true,
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "old",
            "in": "query",
            "required": false,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/sessions/{id}/worktree/markdown": {
      "get": {
        "summary": "Markdown files on the session branch, or the text of one (?path=)",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "path",
            "in": "query",
            "required": false,
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "at",
            "in": "query",
            "required": false,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/sessions/{id}/worktree/file": {
      "get": {
        "summary": "Serve a file from the session workspace (?path=, &download=1)",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/sessions/{id}/worktree/artifacts": {
      "get": {
        "summary": "Files the team produced that can be previewed",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/sessions/{id}/worktree/commit": {
      "post": {
        "summary": "Commit the session worktree",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/sessions/{id}/worktree/merge": {
      "post": {
        "summary": "Merge the session branch into its base branch",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/sessions/{id}/worktree/discard": {
      "post": {
        "summary": "Discard uncommitted changes in the session worktree",
        "responses": {
          "200": {
            "description": "OK"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    }
  }
};


// Integration endpoints use the same services as Smith's management tools.
const integrationPaths: Record<string, unknown> = {
  '/system/folders': { get: { summary: 'Browse local folders', parameters: [{ name: 'path', in: 'query', schema: { type: 'string' } }, { name: 'hidden', in: 'query', schema: { type: 'boolean' } }], responses: { '200': { description: 'Path, parent, home and child folders' }, '400': { description: 'Invalid or inaccessible directory' } } } },
  '/system/branches': { get: { summary: 'List repository branches without changing the checkout, and those a session can continue on (existing)', parameters: [{ name: 'path', in: 'query', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'Current, default, local and remote branches' }, '400': { description: 'Not a repository root' } } } },
  '/teams': {
    get: { summary: 'Saved teams', responses: { '200': { description: 'Teams by name' } } },
    post: { summary: 'Save a team: name, agents, reviewMode, and tools (the MCP servers and skills it uses, per CLI)', responses: { '201': { description: 'The team' }, '400': { description: 'Incomplete team' }, '409': { description: 'The name is taken' } } }
  },
  '/teams/{id}': {
    put: { summary: 'Change the given fields of a team', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'The team' }, '404': { description: 'Unknown team' } } },
    delete: { summary: 'Delete a team; sessions started with it stay', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'Deleted' }, '404': { description: 'Unknown team' } } }
  },
  '/system/cli-tools': { get: { summary: 'MCP servers and skills configured in the agent CLIs, as each sees them in a repository', parameters: [{ name: 'path', in: 'query', required: true, schema: { type: 'string' } }, { name: 'agents', in: 'query', description: 'Comma-separated CLIs; every installed one by default', schema: { type: 'string' } }, { name: 'refresh', in: 'query', schema: { type: 'boolean' } }], responses: { '200': { description: 'Names, descriptions and sources per CLI, without commands or credentials' }, '400': { description: 'Not a repository, or an unknown CLI' } } } },
  '/customizations/mcp': { post: { summary: 'Register a stdio or Streamable HTTP MCP server', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['id', 'name'], properties: { id: { type: 'string' }, name: { type: 'string' }, transport: { type: 'string', enum: ['stdio', 'http'] }, command: { type: 'string' }, args: { type: 'array', items: { type: 'string' } }, env: { type: 'object', additionalProperties: { type: 'string' } }, url: { type: 'string' }, headers: { type: 'object', additionalProperties: { type: 'string' } }, auth: { type: 'string', enum: ['none', 'oauth'] }, oauth: { type: 'object', properties: { clientId: { type: 'string' }, clientSecret: { type: 'string' }, scope: { type: 'string' } } } } } } } }, responses: { '201': { description: 'Registered server with secrets masked' }, '400': { description: 'Invalid definition' }, '409': { description: 'Duplicate id' } } } },
  '/customizations/skills/install': { post: { summary: 'Import a complete skill package and optionally enable it in a session', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['source'], properties: { source: { type: 'string', description: 'Local directory/SKILL.md, Markdown URL or repository/subfolder URL' }, sessionId: { type: 'string' } } } } } }, responses: { '201': { description: 'Installed skill and local bundle path' }, '400': { description: 'Invalid or inaccessible skill package' } } } },
  '/tasks': { post: { summary: 'Give a task to a saved team or to agents named here; it gets a session of its own', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['task', 'repoPath'], properties: { task: { type: 'string' }, repoPath: { type: 'string' }, branch: { type: 'string', description: 'An existing branch to continue on' }, baseBranch: { type: 'string' }, team: { type: 'string', description: 'Id or name of a saved team' }, agents: { type: 'array', items: { type: 'object' } }, tools: { type: 'object', description: 'Per CLI, the MCP servers and skills used' }, reviewMode: { type: 'string', enum: ['fast', 'normal', 'thorough'] }, mode: { type: 'string', enum: ['build', 'ask'] }, until: { type: 'object', description: 'Work in rounds until these commands succeed', required: ['checks'], properties: { checks: { type: 'array', items: { type: 'string' } }, protect: { type: 'array', items: { type: 'string' } }, rounds: { type: 'integer' }, minutes: { type: 'integer' } } }, name: { type: 'string' } } } } } }, responses: { '201': { description: 'The task, started' }, '400': { description: 'Unknown team, repository or branch, or an unusable task list' } } } },
  '/tasks/{id}': { get: { summary: 'State and result of a task', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }, { name: 'wait', in: 'query', description: 'Seconds to hold the answer while the team is working, at most 40', schema: { type: 'number' } }], responses: { '200': { description: 'State, questions, answers, cards, branch and changed files' }, '404': { description: 'Unknown task' } } } },
  '/tasks/{id}/messages': { post: { summary: 'Answer a question of the team, or send a follow-up', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['message'], properties: { message: { type: 'string' }, cardId: { type: 'string' }, mode: { type: 'string', enum: ['build', 'ask'] } } } } } }, responses: { '200': { description: 'The task as it stands' }, '400': { description: 'The message could not be used' }, '404': { description: 'Unknown task' } } } },
  '/mcp/oauth/callback': { get: { summary: 'Single-use OAuth callback with state verification', parameters: [{ name: 'state', in: 'query', required: true, schema: { type: 'string' } }, { name: 'code', in: 'query', schema: { type: 'string' } }], responses: { '200': { description: 'Authorization completed' }, '400': { description: 'Invalid, expired, replayed or rejected authorization' } } } }
};
for (const action of ['connection', 'connect', 'test', 'disconnect']) {
  const method = action === 'connection' ? 'get' : 'post';
  integrationPaths[`/customizations/mcp/{serverId}/${action}`] = { [method]: {
    summary: `${action} a third-party MCP connection`,
    parameters: [{ name: 'serverId', in: 'path', required: true, schema: { type: 'string' } }, ...(method === 'get' ? [{ name: 'sessionId', in: 'query', schema: { type: 'string' } }] : [])],
    ...(method === 'post' ? { requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { sessionId: { type: 'string' } } } } } } } : {}),
    responses: { '200': { description: action === 'connect' ? 'Connected or authorizationUrl to open in browser' : action === 'test' ? 'Connection result and available tools' : 'Connection status without credentials' }, '400': { description: 'Connection failed or authorization required' } }
  } };
}
const sessionId = { name: 'id', in: 'path', required: true, schema: { type: 'string' } };
Object.assign(integrationPaths, {
  '/sessions/{id}/worktree/branch': { get: { summary: 'Whether the session branch is merged into its base branch and pushed, as the local repository knows it', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'base, mergedInto (or null), remote (or null) and pushed' }, '404': { description: 'Unknown session' } } } },
  '/sessions/{id}/worktree/push': { post: { summary: 'Push the session branch to its remote, never by force', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'success, and a message that says what Git said if it failed' }, '404': { description: 'Unknown session' } } } },
  '/sessions/merged': { get: { summary: 'Finished sessions with nothing left to merge into their base branch', responses: { '200': { description: 'Their ids' } } } },
  '/sessions/{id}/review': { post: { summary: "Give the user's comments on lines of the diff to the team as one card", parameters: [sessionId], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['comments'], properties: { comments: { type: 'array', items: { type: 'object', required: ['file', 'line', 'text'], properties: { file: { type: 'string' }, line: { type: 'integer' }, removed: { type: 'boolean' }, code: { type: 'string' }, text: { type: 'string' }, cardId: { type: 'string' } } } } } } } } }, responses: { '200': { description: 'Passed on' }, '400': { description: 'A comment is incomplete, or a plan is being worked out' }, '404': { description: 'Unknown session' } } } },
  '/sessions/{id}/worktree/files': { get: { summary: 'Every file in the worktree that Git does not ignore', parameters: [sessionId], responses: { '200': { description: 'Paths' }, '404': { description: 'Unknown session' } } } }
});
Object.assign(openApiSpec.paths, integrationPaths);
