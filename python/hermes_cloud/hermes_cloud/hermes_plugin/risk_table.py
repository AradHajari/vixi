"""GENERATED from packages/protocol/risk.json by `python -m hermes_cloud.hermes_plugin.risk sync`. Do not edit."""
import json

TABLE = json.loads(r'''{
 "version": 1,
 "notes": [
  "Tool risk table (CONTRACT section 3). Read by packages/protocol/src/risk.ts and, embedded, by python hermes_cloud/hermes_plugin/risk_table.py (regenerate with: python -m hermes_cloud.hermes_plugin.risk sync <path to this file>; a pytest checks they match).",
  "Each dimension is 0-3. reversibility comes from the action, reach from the tool (or the recipients found in args), money from the amount, sensitivity from the highest classification in args or context, blast from the number of records affected.",
  "score = max of the weighted dimensions. sensitivity and blast count only when the call moves something (reversibility, reach or money >= 1): reading a confidential document is not risky by itself, sending it out is.",
  "egress tools (terminal, code, raw browser control) can send data anywhere: in a tainted run their reversibility counts as 2 (send).",
  "rules: first match wins; 'when' maps an arg name to a list of exact values (case-insensitive) or a regex string; '*missing' matches an absent arg.",
  "recipients: email addresses found anywhere in the args set reach (external if any is outside the org's domains, else company) and blast (their count).",
  "money: amountArg is in major units (amountMinorArg in minor units); breaks are minor units of the org currency.",
  "shadowSafe tools still run for an agent in shadow (they are how shadow work is reported); every other non-read call becomes a proposal.",
  "send_email is a teammate sending from its own mailbox: base reach external; recipients found in to/cc narrow it to company when every one is inside the org. Dotted tools (gmail.send, linear.create_issue...) are the control connector gateway's server-side operations for workflow fetch/tool steps.",
  "Swarm tools: delegate_task and the run's board/mailbox tools (board_post, claim, handoff, send_to, ask_user, session_watch) only coordinate helpers inside the instance (score 0, they run in shadow too); every helper's own tool call is evaluated like any other. session_send (starts a turn in another chat) and run_save_workflow keep the default."
 ],
 "actions": {
  "read": 0,
  "draft": 0,
  "write-internal": 1,
  "send": 2,
  "post": 2,
  "delete": 3,
  "pay": 3
 },
 "reach": {
  "self": 0,
  "team": 1,
  "company": 2,
  "external": 3
 },
 "classifications": {
  "public": 0,
  "internal": 1,
  "confidential": 2,
  "restricted": 3
 },
 "moneyMinorBreaks": [
  1,
  5000,
  50000
 ],
 "blastBreaks": [
  1,
  10,
  100
 ],
 "weights": {
  "reversibility": 1,
  "money": 1,
  "reach": 1,
  "sensitivity": 1,
  "blast": 1
 },
 "modeThresholds": {
  "manual": 1,
  "smart": 2,
  "auto": 3
 },
 "modeStrictness": [
  "manual",
  "smart",
  "auto"
 ],
 "stages": {
  "draft": "propose",
  "shadow": "propose",
  "supervised": "supervised",
  "autonomous": "policy",
  "paused": "deny",
  "retired": "deny"
 },
 "supervisedThreshold": 1,
 "default": {
  "action": "write-internal",
  "reach": "self"
 },
 "tools": {
  "read_file": {
   "action": "read",
   "reach": "self"
  },
  "code_outline": {
   "action": "read",
   "reach": "self"
  },
  "tool_describe": {
   "action": "read",
   "reach": "self",
   "shadowSafe": true
  },
  "tool_search": {
   "action": "read",
   "reach": "self",
   "shadowSafe": true
  },
  "connectors": {
   "action": "read",
   "reach": "self",
   "shadowSafe": true
  },
  "search_files": {
   "action": "read",
   "reach": "self"
  },
  "session_search": {
   "action": "read",
   "reach": "self"
  },
  "web_search": {
   "action": "read",
   "reach": "self"
  },
  "web_extract": {
   "action": "read",
   "reach": "self"
  },
  "x_search": {
   "action": "read",
   "reach": "self"
  },
  "vision_analyze": {
   "action": "read",
   "reach": "self"
  },
  "video_analyze": {
   "action": "read",
   "reach": "self"
  },
  "skill_view": {
   "action": "read",
   "reach": "self"
  },
  "skills_list": {
   "action": "read",
   "reach": "self"
  },
  "read_terminal": {
   "action": "read",
   "reach": "self"
  },
  "clarify": {
   "action": "read",
   "reach": "self"
  },
  "todo_list": {
   "action": "read",
   "reach": "self"
  },
  "browser_dialog": {
   "action": "write-internal",
   "reach": "self"
  },
  "browser_vault": {
   "action": "write-internal",
   "reach": "self"
  },
  "browser_exec": {
   "action": "write-internal",
   "reach": "self",
   "egress": true
  },
  "browser_cdp": {
   "action": "write-internal",
   "reach": "self",
   "egress": true
  },
  "computer_use": {
   "action": "write-internal",
   "reach": "self",
   "egress": true
  },
  "terminal": {
   "action": "write-internal",
   "reach": "self",
   "egress": true
  },
  "execute_code": {
   "action": "write-internal",
   "reach": "self",
   "egress": true
  },
  "process": {
   "action": "write-internal",
   "reach": "self",
   "egress": true
  },
  "process_manage": {
   "action": "write-internal",
   "reach": "self",
   "egress": true
  },
  "node_process": {
   "action": "write-internal",
   "reach": "self"
  },
  "write_file": {
   "action": "write-internal",
   "reach": "self"
  },
  "file.write": {
   "action": "write-internal",
   "reach": "self"
  },
  "patch": {
   "action": "write-internal",
   "reach": "self"
  },
  "memory": {
   "action": "write-internal",
   "reach": "self"
  },
  "skill_manage": {
   "action": "write-internal",
   "reach": "self"
  },
  "cronjob_manage": {
   "action": "write-internal",
   "reach": "self"
  },
  "delegate_task": {
   "action": "draft",
   "reach": "self",
   "shadowSafe": true
  },
  "document_create": {
   "action": "draft",
   "reach": "self"
  },
  "spreadsheet_create": {
   "action": "draft",
   "reach": "self"
  },
  "office_edit": {
   "action": "draft",
   "reach": "self"
  },
  "image_generate": {
   "action": "draft",
   "reach": "self"
  },
  "video_generate": {
   "action": "draft",
   "reach": "self"
  },
  "text_to_speech": {
   "action": "draft",
   "reach": "self"
  },
  "request_credential": {
   "action": "write-internal",
   "reach": "self"
  },
  "hermes_cloud_hold_awake": {
   "action": "write-internal",
   "reach": "self"
  },
  "telegram_bot_pair": {
   "action": "write-internal",
   "reach": "self"
  },
  "nodes_list": {
   "action": "read",
   "reach": "self"
  },
  "node_read_file": {
   "action": "read",
   "reach": "self"
  },
  "node_list_files": {
   "action": "read",
   "reach": "self"
  },
  "node_write_file": {
   "action": "write-internal",
   "reach": "self"
  },
  "node_put_file": {
   "action": "write-internal",
   "reach": "self"
  },
  "node_run": {
   "action": "write-internal",
   "reach": "self",
   "egress": true
  },
  "code_delegate": {
   "action": "write-internal",
   "reach": "self",
   "egress": true
  },
  "code_run": {
   "action": "write-internal",
   "reach": "self"
  },
  "whatsapp_chats": {
   "action": "read",
   "reach": "self"
  },
  "whatsapp_read": {
   "action": "read",
   "reach": "self"
  },
  "whatsapp_find_contact": {
   "action": "read",
   "reach": "self"
  },
  "whatsapp_send": {
   "action": "send",
   "reach": "external"
  },
  "telegram_chats": {
   "action": "read",
   "reach": "self"
  },
  "telegram_read": {
   "action": "read",
   "reach": "self"
  },
  "telegram_find_contact": {
   "action": "read",
   "reach": "self"
  },
  "telegram_send": {
   "action": "send",
   "reach": "external"
  },
  "request_payment": {
   "action": "pay",
   "reach": "external",
   "amountArg": "amount"
  },
  "complete_payment": {
   "action": "pay",
   "reach": "external",
   "amountArg": "amount"
  },
  "payment_status": {
   "action": "read",
   "reach": "self"
  },
  "cancel_payment": {
   "action": "write-internal",
   "reach": "self"
  },
  "connected_api": {
   "action": "write-internal",
   "reach": "self",
   "recipients": true,
   "rules": [
    {
     "when": {
      "method": [
       "GET",
       "*missing"
      ]
     },
     "action": "read",
     "reach": "self"
    },
    {
     "when": {
      "method": [
       "DELETE"
      ]
     },
     "action": "delete",
     "reach": "self"
    },
    {
     "when": {
      "path": "chat\\.(postMessage|update|scheduleMessage|postEphemeral)|files\\.upload"
     },
     "action": "post",
     "reach": "company"
    },
    {
     "when": {
      "path": "/drafts/send|/messages/send|sendMail|/send$"
     },
     "action": "send",
     "reach": "external"
    },
    {
     "when": {
      "path": "/drafts|createReply|createForward"
     },
     "action": "draft",
     "reach": "self"
    }
   ]
  },
  "company_search": {
   "action": "read",
   "reach": "self"
  },
  "company_answer": {
   "action": "read",
   "reach": "self"
  },
  "recall": {
   "action": "read",
   "reach": "self"
  },
  "propose": {
   "action": "draft",
   "reach": "self",
   "shadowSafe": true
  },
  "remember": {
   "action": "write-internal",
   "reach": "self",
   "rules": [
    {
     "when": {
      "scope": [
       "team"
      ]
     },
     "action": "write-internal",
     "reach": "team"
    },
    {
     "when": {
      "scope": [
       "org"
      ]
     },
     "action": "write-internal",
     "reach": "company"
    }
   ]
  },
  "request_access": {
   "action": "write-internal",
   "reach": "team"
  },
  "create_task_for": {
   "action": "write-internal",
   "reach": "team"
  },
  "report_to_owner": {
   "action": "draft",
   "reach": "self",
   "shadowSafe": true
  },
  "notify_email": {
   "action": "send",
   "reach": "company",
   "recipients": true
  },
  "notify_internal": {
   "action": "write-internal",
   "reach": "team"
  },
  "notify_slack": {
   "action": "write-internal",
   "reach": "team"
  },
  "open_gaps": {
   "action": "write-internal",
   "reach": "team"
  },
  "exposure_scan": {
   "action": "read",
   "reach": "self"
  },
  "send_email": {
   "action": "send",
   "reach": "external",
   "recipients": true
  },
  "slack.post_message": {
   "action": "post",
   "reach": "company"
  },
  "sheets.read": {
   "action": "read",
   "reach": "self"
  },
  "sheets.append": {
   "action": "write-internal",
   "reach": "company"
  },
  "gmail.send": {
   "action": "send",
   "reach": "external",
   "recipients": true
  },
  "linear.create_issue": {
   "action": "write-internal",
   "reach": "team"
  },
  "jira.create_issue": {
   "action": "write-internal",
   "reach": "team"
  },
  "asana.create_task": {
   "action": "write-internal",
   "reach": "team"
  },
  "hubspot.update_record": {
   "action": "write-internal",
   "reach": "company"
  },
  "salesforce.update_record": {
   "action": "write-internal",
   "reach": "company"
  },
  "quickbooks.create_bill": {
   "action": "write-internal",
   "reach": "company",
   "amountArg": "amount"
  },
  "xero.create_bill": {
   "action": "write-internal",
   "reach": "company",
   "amountArg": "amount"
  },
  "shop_context": {
   "action": "read",
   "reach": "self"
  },
  "shopify_store_overview": {
   "action": "read",
   "reach": "self"
  },
  "shopify_graphql_query": {
   "action": "read",
   "reach": "self"
  },
  "shopify_bulk_query": {
   "action": "read",
   "reach": "self"
  },
  "version_history": {
   "action": "read",
   "reach": "self"
  },
  "version_show": {
   "action": "read",
   "reach": "self"
  },
  "coding_agents_status": {
   "action": "read",
   "reach": "self"
  },
  "coding_task_status": {
   "action": "read",
   "reach": "self"
  },
  "shopify_graphql_mutation": {
   "action": "post",
   "reach": "company",
   "rules": [
    {
     "when": {
      "document": "refundCreate|returnRefund|orderCapture|orderMarkAsPaid|giftCard|storeCredit|transactionCreate|orderEditCommit"
     },
     "action": "pay",
     "reach": "external"
    },
    {
     "when": {
      "document": "\\w+Delete\\b|orderCancel|bulkOperationRunMutation"
     },
     "action": "delete",
     "reach": "company"
    }
   ]
  },
  "version_restore": {
   "action": "post",
   "reach": "company"
  },
  "coding_task_delegate": {
   "action": "post",
   "reach": "company"
  },
  "coding_task_cancel": {
   "action": "write-internal",
   "reach": "self"
  },
  "calendar_list_calendars": {
   "action": "read",
   "reach": "self"
  },
  "calendar_events": {
   "action": "read",
   "reach": "self"
  },
  "calendar_find_time": {
   "action": "read",
   "reach": "self"
  },
  "maps": {
   "action": "read",
   "reach": "self"
  },
  "shop_rank": {
   "action": "read",
   "reach": "self"
  },
  "deals": {
   "action": "write-internal",
   "reach": "self"
  },
  "shop_check": {
   "action": "read",
   "reach": "self"
  },
  "marketplace_search": {
   "action": "read",
   "reach": "self"
  },
  "todo_view": {
   "action": "read",
   "reach": "self"
  },
  "workspace_view": {
   "action": "read",
   "reach": "self"
  },
  "workspace_update": {
   "action": "write-internal",
   "reach": "self"
  },
  "workspace_create": {
   "action": "write-internal",
   "reach": "self"
  },
  "workspace_assign": {
   "action": "write-internal",
   "reach": "self"
  },
  "automation_list": {
   "action": "read",
   "reach": "self"
  },
  "automation_test": {
   "action": "read",
   "reach": "self"
  },
  "share_file": {
   "action": "write-internal",
   "reach": "self",
   "rules": [
    {
     "when": {
      "public": [
       "true"
      ]
     },
     "action": "post",
     "reach": "external"
    }
   ]
  },
  "calendar_create_event": {
   "action": "write-internal",
   "reach": "self",
   "recipients": true,
   "rules": [
    {
     "when": {
      "notify_guests": [
       "true"
      ]
     },
     "action": "send",
     "reach": "external"
    }
   ]
  },
  "calendar_update_event": {
   "action": "write-internal",
   "reach": "self",
   "recipients": true,
   "rules": [
    {
     "when": {
      "notify_guests": [
       "true"
      ]
     },
     "action": "send",
     "reach": "external"
    }
   ]
  },
  "calendar_delete_event": {
   "action": "write-internal",
   "reach": "self",
   "rules": [
    {
     "when": {
      "scope": [
       "all",
       "following"
      ]
     },
     "action": "delete",
     "reach": "self"
    }
   ]
  },
  "calendar_respond": {
   "action": "send",
   "reach": "external"
  },
  "todo_add": {
   "action": "write-internal",
   "reach": "self"
  },
  "todo_update": {
   "action": "write-internal",
   "reach": "self"
  },
  "todo_complete": {
   "action": "write-internal",
   "reach": "self"
  },
  "todo_plan_day": {
   "action": "draft",
   "reach": "self"
  },
  "automation_create": {
   "action": "write-internal",
   "reach": "self"
  },
  "automation_update": {
   "action": "write-internal",
   "reach": "self"
  },
  "automation_pause": {
   "action": "write-internal",
   "reach": "self"
  },
  "automation_resume": {
   "action": "write-internal",
   "reach": "self"
  },
  "automation_run_now": {
   "action": "write-internal",
   "reach": "self"
  },
  "automation_cancel": {
   "action": "write-internal",
   "reach": "self"
  },
  "automation_delete": {
   "action": "delete",
   "reach": "self"
  },
  "todo_delete": {
   "action": "write-internal",
   "reach": "self"
  },
  "todo_suggest": {
   "action": "draft",
   "reach": "self"
  },
  "agent_manage": {
   "action": "write-internal",
   "reach": "self",
   "rules": [
    {
     "when": {
      "action": [
       "list",
       "activity"
      ]
     },
     "action": "read",
     "reach": "self"
    },
    {
     "when": {
      "action": [
       "delete"
      ]
     },
     "action": "delete",
     "reach": "self"
    }
   ]
  },
  "board_read": {
   "action": "read",
   "reach": "self"
  },
  "wait_for_message": {
   "action": "read",
   "reach": "self"
  },
  "sessions_list": {
   "action": "read",
   "reach": "self"
  },
  "board_post": {
   "action": "draft",
   "reach": "self",
   "shadowSafe": true
  },
  "claim": {
   "action": "draft",
   "reach": "self",
   "shadowSafe": true
  },
  "handoff": {
   "action": "draft",
   "reach": "self",
   "shadowSafe": true
  },
  "send_to": {
   "action": "draft",
   "reach": "self",
   "shadowSafe": true
  },
  "ask_user": {
   "action": "draft",
   "reach": "self",
   "shadowSafe": true
  },
  "session_watch": {
   "action": "draft",
   "reach": "self",
   "shadowSafe": true
  }
 }
}''')
