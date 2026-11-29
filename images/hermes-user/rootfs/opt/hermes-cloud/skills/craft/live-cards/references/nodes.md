# vixi-ui/1 Node Details & Examples

## Full input & media fields
- `gallery`: `{items(≤12): [{src, alt, caption?}], layout?: "grid"|"carousel"}`
- `avatar_list`: `{items(≤12): [{name, detail?, status?: "online"|"away"|"busy"|"offline", image?}]}`
- `steps_guide`: `{steps(≤12): [{title, detail?, image?}]}`
- `accordion`: `{items(≤8): [{id?, title, detail?, open?, children}]}`
- `grid`: `{items(≤12): [{id?, icon?, title, value?, detail?}]}`
- `choice`: `{id, label?, multi?, options: [{id, label, detail?}], action?}`
- `checklist`: `{id, label?, items(≤20): [{id, label, detail?}], value?: [ids]}`
- `diff`: `{id, file, ours_label?, theirs_label?, hunks: [{id, before?, ours, theirs, after?, choice?, lines?}], resolved?}` (values: `{<diff id>: {<hunk id>: "ours"|"theirs"|"both"|{choice:"edit", lines}}}`)
- `commit_graph`: `{branches: [{name}] (≤4), commits (oldest first): [{id, branch: <index>, message, parents?, pending?}]}`

## Example card (`ui_show`)
```json
{
  "schema": "vixi-ui/1",
  "title": "3 laptops under $1,500",
  "glyph": "laptop",
  "summary": "Three picks for video editing.",
  "body": [
    {
      "type": "compare",
      "id": "pick",
      "action": "choose",
      "options": [
        {"id": "a", "title": "MacBook Air M4", "price": "$1,299", "recommended": true},
        {"id": "b", "title": "ASUS ProArt P16", "price": "$1,449"}
      ]
    }
  ],
  "actions": [{"id": "choose", "label": "Choose", "style": "primary"}]
}
```

## Example `ui_update` patches
- Progress: `[{id:"s2", set:{status:"done"}}, {id:"s3", set:{status:"running"}}]`
- Fresh stats: `[{id:"rev", set:{value:"$13,120", delta:"+14%"}}, {id:"goal", set:{value:68}}]`
- After Resolve: `[{id:"$card", set:{state:"Resolved", tone:"success"}}, {id:"merge", set:{disabled:false}}, {id:"resolve", remove:true}]`
- Finished: `[{id:"$card", set:{state:"Booked", tone:"success", summary:"<result in one line>", done:true}}]`
