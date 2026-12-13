# Scheduled tasks

In **Settings → General → Scheduled tasks**, choose a project on the primary server, a model, a title and a prompt. Every run opens a fresh conversation in that project's folder with approval requests enabled. Only schedule prompts you trust. Tasks can overlap and use your provider quota.

- **Once** runs at the selected local date and time.
- **Repeat** starts at the chosen time and repeats after a fixed number of elapsed minutes. Use 60 for hourly, 1,440 for every 24 hours or 10,080 for every seven days. After a daylight saving change the local hour can shift.
- **Webhook** runs when the server accepts a POST with this task's private bearer token. The request body is ignored so callers cannot supply instructions. Save the token when creating the task. Only its hash is stored.

The server checks for work every ten seconds. It must be running to receive webhooks. Timed tasks missed while the server is down run once when it returns, then resume their original cadence.

In **Saved tasks**, expand **Prompt** to review the instructions, or pause, resume or delete a task. Resuming an overdue timer runs it once. Deleting a task revokes its webhook and cancels future runs. A run already in progress continues. **Sent** means the prompt was dispatched. Open the conversation to check progress and answer approvals.

## Calling a webhook

Use the address shown at creation. A loopback address only works on the server machine. For an existing trusted HTTPS connection, use the same path on that host. Keep tokens out of query strings and logs.

```powershell
Invoke-WebRequest -Method Post -Uri "$env:M3_SERVER/api/scheduled-tasks/trigger" `
  -Headers @{ Authorization = "Bearer $env:M3_TASK_TOKEN" }
```

A **202** means the trigger was queued. A **401** means the token is missing, invalid, revoked or paused. A **429** means a trigger is already queued or the last prompt was sent less than one minute ago. Wait before trying again.
