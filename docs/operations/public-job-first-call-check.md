# Public job list: first-call check

Run after releasing the public job functions to AWS development, with the public address still
closed. The release and the calls need the owner's yes in the session that does them.

Best run right after a database restore: that is when the failures were seen.

1. Confirm no other public job function call is running, and note the live version:

   ```bash
   aws lambda get-alias --region us-east-2 --function-name ai-job-apply-development-public-job-projection --name development --query FunctionVersion
   ```

2. Call the list four times, about two seconds apart. The first call after a release starts a new
   environment. Note the time and result of each:

   ```bash
   aws lambda invoke --region us-east-2 --function-name ai-job-apply-development-public-job-projection:development --cli-binary-format raw-in-base64-out --payload '{"schemaVersion":1,"operation":"sitemap","cursor":null}' --query FunctionError /dev/stdout
   ```

3. In the platform application log group, find `public_job_database_sign_in`. There is one entry for
   each call that signed in, waited for a sign-in, or failed.
4. In the PostgreSQL log, look for `too many connections for role "ai_job_apply_public_job_reader"`
   in the same minutes.
5. Leave the function idle for 15 minutes or more and repeat steps 2 to 4 once.

## Reading the log

| What the entry shows | Where the time went |
|---|---|
| `passwordAskedMs` is null and `startedInThisCall` is true | Before the password: network, TLS or startup |
| `passwordAskedMs` is large | The same steps, but they finished |
| `passwordAskedMs` is small, `tokenMs` is null or large | Building the IAM token in the function |
| `tokenMs` is small, `afterTokenMs` is large | After the token was handed over: the server's password check (RDS IAM), or the network |

`afterTokenMs` also includes the query, which the database stops after two seconds. When
`startedInThisCall` is false, the call waited for a sign-in that an earlier call started, and
`afterTokenMs` counts from that earlier call, including any time the function was paused.

## Pass or fail

- Pass: the first call succeeds in under five seconds in both rounds, and there is no "too many
  connections" line. Then time a cold page load through the website before opening the address.
- Fix works, stall remains: early calls end with `READ_DEADLINE`, a later call succeeds with
  `startedInThisCall` false, and there is no "too many connections" line. Public pages stay off. If
  this happens only after a restore, calling the list until it succeeds is a possible restore step.
- Fail: a "too many connections" line, or any other `outcome`. A connection still held by the
  previous function version also causes that line, because the role allows one connection.
