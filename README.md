# Northstar — Service Bus support request intake

Deploy a support request form to [Azure App Service Builder](https://builder.appservice.azure.com/docs/) and connect it to Azure Service Bus. The API returns a ticket reference only after Service Bus accepts the message. A designated staff member can then peek at the queue and complete the next available ticket.

Builder hosts a static site at `/` and a Node.js HTTP API at `/api`. Triage runs on demand in the same API: the app doesn't need a worker or a second compute service, and messages stay in Service Bus until staff complete them. This is a connected DEV/TEST sample, not a help desk or an offline demo. Use fictional details only. Completed tickets are removed and aren't retained by this app.

![Northstar form and staff triage before the Service Bus Connection is configured](docs/assets/northstar-support-intake.png)

## Prerequisites

- Git, Node.js 24 with npm, an Azure subscription, and permission to deploy Builder apps, create a Service Bus namespace and queue, and assign data roles at queue scope.
- For the CLI walkthrough: Bash, Azure CLI, `jq`, `zip`, `unzip`, and the [Builder CLI](https://builder.appservice.azure.com/docs/). Sign in to both CLIs in your test tenant. Use a new resource group in a [supported Builder region](https://builder.appservice.azure.com/docs/resources/regions/), such as West US 2.
- Review [Builder pricing](https://builder.appservice.azure.com/docs/resources/cost/) and [Service Bus pricing](https://azure.microsoft.com/pricing/details/service-bus/). Service Bus is billed separately. This tutorial uses a dedicated public network endpoint with local (SAS/key) authentication disabled. Do not change networking on an existing production namespace.

## Run locally

```bash
git clone https://github.com/AzureAppService/app-service-builder-support-intake-servicebus.git
cd app-service-builder-support-intake-servicebus
npm --prefix server ci
npm --prefix server test
HOST=127.0.0.1 npm --prefix server start
```

Open `http://127.0.0.1:8080`. Without queue settings the form shows a setup message and cannot submit. `/api/health` checks the HTTP process, not Service Bus.

For connected local intake, grant your own Entra account **Azure Service Bus Data Sender** at the test queue scope, sign in with `az login`, and start the same command with `SUPPORT_CREDENTIAL=azure-cli`, `SERVICE_BUS_NAMESPACE=<namespace>.servicebus.windows.net`, and `SERVICE_BUS_ENTITY_NAME=support-intake`. Leave staff variables unset locally. Staff authorization uses identity headers that Builder sets and protects after visitor sign-in; do not enable triage behind another ingress that does not strip caller-supplied copies.

## Deploy and connect using the CLI

### 1. Create a test app and deploy the unconfigured source

Run these commands from a clean clone. Set your test subscription and tenant, and choose globally unique app and namespace names.

```bash
SUB='<subscription-id>'
TENANT='<tenant-id>'
RG='<new-test-resource-group>'
APP='<unique-builder-app-name>'
NS='<unique-service-bus-namespace>'
QUEUE='support-intake'

az login --tenant "$TENANT"
builder login
az group create --subscription "$SUB" --name "$RG" --location westus2
builder app create --name "$APP" -s "$SUB" -g "$RG" --location westus2 \
  --assign-identity '[system]' --yes

git archive --format=zip --output=../support-intake-source.zip HEAD
unzip -p ../support-intake-source.zip builder.yaml | cmp - builder.yaml
builder app deploy --name "$APP" -s "$SUB" -g "$RG" \
  --source-archive ../support-intake-source.zip --manifest ./builder.yaml
```

The archive must contain `builder.yaml` at its root, identical byte for byte to the separate `--manifest`. To have Builder package the source, replace those two options with `--source .` from a clean checkout. After the first successful version, the runtime shows an unconfigured queue and cannot store requests.

### 2. Require sign-in and create the queue

The sample uses Microsoft Entra sign-in for visitors in your test tenant and authorizes one designated staff account using its object ID. Builder's **visitor sign-in** and the **app's system-assigned identity** are separate. Only the latter receives Service Bus permissions.

```bash
mkdir -p .local
APP_ARM="https://management.azure.com/subscriptions/$SUB/resourceGroups/$RG/providers/Microsoft.Web/builderApps/$APP"
APP_URL="$APP_ARM?api-version=2026-09-01-preview"
jq -n --arg tenant "$TENANT" \
  '{mode:"required",primaryBrowserProvider:"entraId",entraId:{state:"Enabled",applicationMode:"managed",allowedTenantIds:[$tenant]}}' \
  > .local/auth.json
builder app auth set --name "$APP" -s "$SUB" -g "$RG" --body @.local/auth.json
```

Verify the saved `default` configuration. If Builder CLI 0.0.2 reports `Auth configuration 'current' was not found`, this read checks whether the update actually took effect without retrying the mutation:

```bash
az rest --method get --url "$APP_ARM/authConfigs/default?api-version=2026-09-01-preview" \
  --query 'properties.{mode:mode,provider:primaryBrowserProvider,tenants:entraId.allowedTenantIds}'
```

Confirm `required`, `entraId`, and your test tenant. If they don't match, configure and verify the policy in the Builder portal before continuing.

```bash
az servicebus namespace create --subscription "$SUB" -g "$RG" -n "$NS" \
  --location westus2 --sku Standard --disable-local-auth true
QUEUE_ID=$(az servicebus queue create --subscription "$SUB" -g "$RG" \
  --namespace-name "$NS" -n "$QUEUE" --query id -o tsv)
PRINCIPAL=$(az rest --method get --url "$APP_URL" --query identity.principalId -o tsv)
test -n "$QUEUE_ID" && test -n "$PRINCIPAL"
for ROLE in 'Azure Service Bus Data Sender' 'Azure Service Bus Data Receiver'; do
  az role assignment create --subscription "$SUB" --assignee-object-id "$PRINCIPAL" \
    --assignee-principal-type ServicePrincipal --role "$ROLE" --scope "$QUEUE_ID"
done
```

Use the principal (object) ID, not a client ID. **Data Sender** authorizes intake; **Data Receiver** authorizes peek and completion. Neither role is granted at namespace or subscription scope. Role changes can take time to propagate.

### 3. Save a named Service Bus Connection and deploy it

The named Connection supplies both the namespace and queue name. Only staff settings are regular app variables. Use your own signed-in user's object ID for a one-person test, or substitute the designated teammate's object ID in the test tenant.

```bash
STAFF=$(az ad signed-in-user show --query id -o tsv)
jq -n --arg staff "$STAFF" \
  '{SUPPORT_STAFF_ID:$staff,SUPPORT_STAFF_PROVIDER:"aad"}' \
  > .local/variables.json
builder app version-config variables update --name "$APP" -s "$SUB" -g "$RG" \
  --settings @.local/variables.json

NS_ID=$(az servicebus namespace show --subscription "$SUB" -g "$RG" -n "$NS" --query id -o tsv)
jq --arg id "$NS_ID" --arg fqdn "$NS.servicebus.windows.net" --arg queue "$QUEUE" \
  '.resourceId=$id | .settings[0].value=$fqdn | .settings[1].value=$queue' \
  connection.json > .local/connection.json
az rest --method get --url "$APP_URL" > .local/app.json
ETAG=$(jq -er .etag .local/app.json)
jq --slurpfile next .local/connection.json \
  '{properties:{versionConfiguration:{connections:((.properties.versionConfiguration.connections // []) |
    map(select((.name | ascii_downcase) != ($next[0].name | ascii_downcase))) + $next)}}}' \
  .local/app.json > .local/update.json
az rest --method patch --url "$APP_URL" --headers "If-Match=$ETAG" --body @.local/update.json
az rest --method get --url "$APP_URL" --query properties.versionConfiguration.connections

builder app deploy --name "$APP" -s "$SUB" -g "$RG" \
  --source-archive ../support-intake-source.zip --manifest ./builder.yaml
builder app show --name "$APP" -s "$SUB" -g "$RG"
```

The [ARM fallback](https://builder.appservice.azure.com/docs/guides/connect-to-services/#save-a-managed-identity-connection-with-azure-cli-and-arm) also works when the installed Builder CLI doesn't have a `connections` command. The ETag prevents overwriting a concurrent change; on HTTP 412, read and reconcile the latest state before saving again. Keep `.local/` uncommitted. Do not duplicate either Service Bus mapping in Variables, set `AZURE_CLIENT_ID`, or add a connection string or SAS key. Deploy a new version instead of reactivating a historical version.

## Deploy and connect using the portals

1. Fork the sample. In the [Builder portal](https://builder.appservice.azure.com/), select **Create > Let Builder handle it**, authorize the Builder GitHub App for the fork, and pick the fork and branch. Use the repository root, your test subscription and group, and West US 2. Require **Microsoft Entra ID** sign-in limited to your test tenant on creation if available; otherwise set it in **Authentication** after the first deployment, before connecting the queue.
2. In **Identity**, turn on **System assigned**, save and deploy, and copy the app's principal (object) ID. Separately, in the [Azure portal](https://portal.azure.com/), create a **Service Bus** Standard namespace in the test group. Keep its public endpoint reachable for the Builder preview. Under the namespace's local authentication setting, disable SAS/local authentication. Create a queue named `support-intake` without sessions. Under the **queue's** **Access control (IAM)**, grant the app identity both **Azure Service Bus Data Sender** and **Azure Service Bus Data Receiver**. Pick only the dedicated queue for scope.
3. In Builder **Variables**, add `SUPPORT_STAFF_ID=<designated user's Entra object ID>` and `SUPPORT_STAFF_PROVIDER=aad`. Save without deploying.
4. Open **Architecture > Add connection > Service Bus**. Name the Connection `support-queue`, choose the namespace, and select **System-assigned managed identity**. Map `namespace` to `SERVICE_BUS_NAMESPACE` with `<namespace>.servicebus.windows.net` (no scheme), and `entityName` to `SERVICE_BUS_ENTITY_NAME` with `support-intake`. Both fields are required. Save with **Add connection**.
5. From **Versions**, deploy the current source with desired configuration and wait for success. Open the runtime URL from **Overview**.

## Verify the queue

1. Sign in as a test user. Select **Technical issue**, enter `Export button is unavailable` for the subject, and use `The demo report does not download from the fictional account.` as the description. Submit and copy the **Request queued** reference.
2. As the designated staff user, select **Peek at queue**. Confirm that the subject and reference match. Select **Complete next** and confirm the prompt. Verify that the completion reference matches and the queue no longer shows the ticket.
3. As a different permitted test user, verify intake still works and clicking **Peek at queue** reports that triage is staff-only. Ask the staff user to complete that test message as well.

Peek is nondestructive; with concurrent staff or other consumers the next lockable message can differ from the peek results. The sample reports the actual completed reference. A healthy `/api/health`, a configured status, or an **Active** Connection does not prove access. If queue operations fail, check **runtime logs**, namespace FQDN and reachability, disabled local auth, the current app principal ID, and the two roles on the exact queue. Do not widen roles to make the sample work.

## Clean up

If you're finished, delete the test app with `builder app delete --name "$APP" -s "$SUB" -g "$RG"`. Delete the dedicated Service Bus namespace with `az servicebus namespace delete --subscription "$SUB" -g "$RG" -n "$NS"` only if no other work depends on it. Deleting the app does not delete the namespace or its queued messages; deleting the namespace removes the test queue and its data. Leave shared resources untouched.

## Make it yours

Edit the categories in `client/public/index.html` and `server/intake.js` together. For real support data, add a staff role model, rate limits, privacy and retention controls, and a durable record of completed tickets. Use a separate queue for testing.
