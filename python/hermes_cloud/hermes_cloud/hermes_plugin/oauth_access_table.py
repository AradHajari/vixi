"""GENERATED from packages/protocol/connections.json by `python -m hermes_cloud.hermes_plugin.oauth_access sync`. Do not edit."""
import json

TABLE = json.loads(r'''{
 "google": {
  "name": "Google",
  "access": [
   {
    "id": "gmail_read",
    "scopes": [
     "gmail.readonly"
    ]
   },
   {
    "id": "calendar_read",
    "scopes": [
     "calendar.readonly"
    ]
   },
   {
    "id": "drive_read",
    "scopes": [
     "drive.readonly"
    ]
   },
   {
    "id": "gmail_send",
    "scopes": [
     "gmail.compose"
    ],
    "write": true,
    "rules": [
     {
      "m": [
       "POST",
       "PUT",
       "DELETE"
      ],
      "p": "^(/upload)?/gmail/v1/users/me/(messages/send|drafts(/send|/[^/]+)?)$"
     }
    ]
   },
   {
    "id": "gmail_organize",
    "scopes": [
     "gmail.modify"
    ],
    "write": true,
    "rules": [
     {
      "m": [
       "POST",
       "PUT",
       "PATCH",
       "DELETE"
      ],
      "p": "^(/upload)?/gmail/v1/(?!users/me/(watch|stop)$)"
     }
    ]
   },
   {
    "id": "calendar_edit",
    "scopes": [
     "calendar.events"
    ],
    "write": true,
    "rules": [
     {
      "m": [
       "POST",
       "PUT",
       "PATCH",
       "DELETE"
      ],
      "h": "www.googleapis.com",
      "p": "^/calendar/v3/(?!freeBusy$)"
     }
    ]
   },
   {
    "id": "tasks_edit",
    "scopes": [
     "tasks"
    ],
    "write": true,
    "rules": [
     {
      "m": [
       "POST",
       "PUT",
       "PATCH",
       "DELETE"
      ],
      "h": "tasks.googleapis.com",
      "p": "^/tasks/v1/"
     }
    ]
   }
  ],
  "implies": {
   "gmail.modify": [
    "gmail.readonly",
    "gmail.compose"
   ],
   "https://mail.google.com/": [
    "gmail.readonly",
    "gmail.compose",
    "gmail.modify"
   ],
   "calendar": [
    "calendar.readonly",
    "calendar.events"
   ],
   "drive": [
    "drive.readonly"
   ]
  }
 },
 "microsoft": {
  "name": "Microsoft",
  "access": [
   {
    "id": "mail_read",
    "scopes": [
     "Mail.Read"
    ]
   },
   {
    "id": "calendar_read",
    "scopes": [
     "Calendars.Read"
    ]
   },
   {
    "id": "mail_send",
    "scopes": [
     "Mail.Send"
    ],
    "write": true,
    "rules": [
     {
      "m": [
       "POST"
      ],
      "h": "graph.microsoft.com",
      "p": "^/(v1\\.0|beta)/me/(sendMail|messages/[^/]+/(send|reply|replyAll|forward))$"
     }
    ]
   },
   {
    "id": "mail_organize",
    "scopes": [
     "Mail.ReadWrite"
    ],
    "write": true,
    "rules": [
     {
      "m": [
       "POST",
       "PATCH",
       "PUT",
       "DELETE"
      ],
      "h": "graph.microsoft.com",
      "p": "^/(v1\\.0|beta)/me/(messages|mailFolders)"
     }
    ]
   },
   {
    "id": "calendar_edit",
    "scopes": [
     "Calendars.ReadWrite"
    ],
    "write": true,
    "rules": [
     {
      "m": [
       "POST",
       "PATCH",
       "PUT",
       "DELETE"
      ],
      "h": "graph.microsoft.com",
      "p": "^/(v1\\.0|beta)/me/(events|calendars?)(/(?!getSchedule$)|$)"
     }
    ]
   },
   {
    "id": "tasks_edit",
    "scopes": [
     "Tasks.ReadWrite"
    ],
    "write": true,
    "rules": [
     {
      "m": [
       "POST",
       "PATCH",
       "PUT",
       "DELETE"
      ],
      "h": "graph.microsoft.com",
      "p": "^/(v1\\.0|beta)/me/todo/"
     }
    ]
   }
  ],
  "implies": {
   "mail.readwrite": [
    "mail.read"
   ],
   "calendars.readwrite": [
    "calendars.read"
   ]
  }
 },
 "slack": {
  "name": "Slack",
  "access": [
   {
    "id": "slack_read",
    "scopes": [
     "channels:read",
     "channels:history",
     "groups:read",
     "groups:history",
     "im:read",
     "im:history",
     "mpim:read",
     "mpim:history",
     "users:read",
     "users:read.email",
     "team:read",
     "search:read"
    ]
   },
   {
    "id": "slack_send",
    "scopes": [
     "chat:write"
    ],
    "write": true,
    "rules": [
     {
      "m": [
       "POST"
      ],
      "h": "slack.com",
      "p": "^/api/chat\\.(postMessage|update|delete|scheduleMessage|meMessage|postEphemeral)$"
     }
    ]
   }
  ]
 },
 "github": {
  "name": "GitHub",
  "access": [
   {
    "id": "github_profile",
    "scopes": [
     "read:user"
    ]
   },
   {
    "id": "github_repos",
    "scopes": [
     "repo"
    ],
    "write": true,
    "rules": [
     {
      "m": [
       "POST",
       "PUT",
       "PATCH",
       "DELETE"
      ],
      "h": "api.github.com",
      "p": "^/(repos/|user/repos$|orgs/[^/]+/repos$)"
     }
    ]
   }
  ],
  "implies": {
   "repo": [
    "public_repo"
   ]
  }
 },
 "dropbox": {
  "name": "Dropbox",
  "access": [
   {
    "id": "dropbox_read",
    "scopes": [
     "account_info.read",
     "files.metadata.read",
     "files.content.read"
    ]
   },
   {
    "id": "dropbox_save",
    "scopes": [
     "files.content.write"
    ],
    "write": true,
    "rules": [
     {
      "m": [
       "POST"
      ],
      "p": "^/2/files/(upload|upload_session/|create_folder|delete|move|copy|save_url|permanently_delete|restore)"
     }
    ]
   }
  ]
 },
 "linear": {
  "name": "Linear",
  "access": [
   {
    "id": "linear_read",
    "scopes": [
     "read"
    ]
   },
   {
    "id": "linear_write",
    "scopes": [
     "write"
    ],
    "write": true
   }
  ]
 },
 "todoist": {
  "name": "Todoist",
  "access": [
   {
    "id": "todoist_read",
    "scopes": [
     "data:read"
    ]
   },
   {
    "id": "todoist_write",
    "scopes": [
     "data:read_write"
    ],
    "write": true,
    "rules": [
     {
      "m": [
       "POST",
       "PUT",
       "PATCH",
       "DELETE"
      ],
      "h": "api.todoist.com",
      "p": "^/(api|rest)/"
     }
    ]
   }
  ],
  "implies": {
   "data:read_write": [
    "data:read"
   ]
  }
 },
 "atlassian": {
  "name": "Jira & Confluence",
  "access": [
   {
    "id": "atlassian_read",
    "scopes": [
     "read:me",
     "read:jira-work",
     "read:jira-user",
     "search:confluence",
     "read:confluence-content.all"
    ]
   },
   {
    "id": "jira_write",
    "scopes": [
     "write:jira-work"
    ],
    "write": true,
    "rules": [
     {
      "m": [
       "POST",
       "PUT",
       "PATCH",
       "DELETE"
      ],
      "h": "api.atlassian.com",
      "p": "^/ex/jira/[^/]+/rest/(?!api/[23]/(search|jql|issue/picker|expression)|agile/[^/]+/board/[^/]+/issue)"
     }
    ]
   },
   {
    "id": "confluence_write",
    "scopes": [
     "write:confluence-content"
    ],
    "write": true,
    "rules": [
     {
      "m": [
       "POST",
       "PUT",
       "PATCH",
       "DELETE"
      ],
      "h": "api.atlassian.com",
      "p": "^/ex/confluence/"
     }
    ]
   }
  ]
 },
 "figma": {
  "name": "Figma",
  "access": [
   {
    "id": "figma_read",
    "scopes": [
     "current_user:read",
     "file_content:read",
     "file_metadata:read",
     "file_comments:read",
     "folder_metadata:read"
    ]
   },
   {
    "id": "figma_comment",
    "scopes": [
     "file_comments:write"
    ],
    "write": true,
    "rules": [
     {
      "m": [
       "POST",
       "DELETE"
      ],
      "h": "api.figma.com",
      "p": "^/v1/files/[^/]+/comments"
     }
    ]
   }
  ]
 },
 "reddit": {
  "name": "Reddit",
  "access": [
   {
    "id": "reddit_read",
    "scopes": [
     "identity",
     "read",
     "history",
     "mysubreddits"
    ]
   },
   {
    "id": "reddit_post",
    "scopes": [
     "submit",
     "privatemessages"
    ],
    "write": true,
    "rules": [
     {
      "m": [
       "POST"
      ],
      "h": "oauth.reddit.com",
      "p": "^/api/(submit|comment|compose|editusertext|del)$"
     }
    ]
   }
  ]
 },
 "x": {
  "name": "X (Twitter)",
  "access": [
   {
    "id": "x_read",
    "scopes": [
     "tweet.read",
     "users.read",
     "offline.access"
    ]
   },
   {
    "id": "x_post",
    "scopes": [
     "tweet.write"
    ],
    "write": true,
    "rules": [
     {
      "m": [
       "POST",
       "DELETE"
      ],
      "p": "^/2/tweets"
     }
    ]
   }
  ]
 },
 "airtable": {
  "name": "Airtable",
  "access": [
   {
    "id": "airtable_read",
    "scopes": [
     "data.records:read",
     "schema.bases:read",
     "user.email:read"
    ]
   },
   {
    "id": "airtable_write",
    "scopes": [
     "data.records:write"
    ],
    "write": true,
    "rules": [
     {
      "m": [
       "POST",
       "PUT",
       "PATCH",
       "DELETE"
      ],
      "h": "api.airtable.com",
      "p": "^/v0/(?!meta/)[^/]+/[^/]+(/[^/]+)?$"
     }
    ]
   }
  ]
 },
 "miro": {
  "name": "Miro",
  "access": [
   {
    "id": "miro_read",
    "scopes": [
     "boards:read"
    ]
   },
   {
    "id": "miro_write",
    "scopes": [
     "boards:write"
    ],
    "write": true,
    "rules": [
     {
      "m": [
       "POST",
       "PUT",
       "PATCH",
       "DELETE"
      ],
      "h": "api.miro.com",
      "p": "^/v2/boards"
     }
    ]
   }
  ]
 },
 "xero": {
  "name": "Xero",
  "access": [
   {
    "id": "xero_read",
    "scopes": [
     "openid",
     "email",
     "profile",
     "offline_access",
     "accounting.invoices.read",
     "accounting.payments.read",
     "accounting.contacts.read",
     "accounting.settings.read"
    ]
   },
   {
    "id": "xero_write",
    "scopes": [
     "accounting.invoices",
     "accounting.payments",
     "accounting.contacts"
    ],
    "write": true,
    "rules": [
     {
      "m": [
       "POST",
       "PUT",
       "DELETE"
      ],
      "h": "api.xero.com",
      "p": "^/api\\.xro/2\\.0/"
     }
    ]
   }
  ],
  "implies": {
   "accounting.invoices": [
    "accounting.invoices.read"
   ],
   "accounting.payments": [
    "accounting.payments.read"
   ],
   "accounting.contacts": [
    "accounting.contacts.read"
   ]
  }
 },
 "monday": {
  "name": "monday.com",
  "access": [
   {
    "id": "monday_read",
    "scopes": [
     "me:read",
     "boards:read",
     "users:read"
    ]
   },
   {
    "id": "monday_write",
    "scopes": [
     "boards:write"
    ],
    "write": true
   }
  ]
 }
}''')
