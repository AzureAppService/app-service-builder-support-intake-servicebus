import { AzureCliCredential, ManagedIdentityCredential } from '@azure/identity';
import { ServiceBusClient } from '@azure/service-bus';

export function connectQueue(env, host) {
  const namespace = env.SERVICE_BUS_NAMESPACE;
  const name = env.SERVICE_BUS_ENTITY_NAME;
  if (!namespace && !name) return null;
  if (!/^[a-z][a-z0-9-]{4,49}\.servicebus\.windows\.net$/i.test(namespace ?? '') ||
      !/^[a-z0-9][a-z0-9._-]{0,259}$/i.test(name ?? '')) {
    throw new Error('Set SERVICE_BUS_NAMESPACE to the Azure public-cloud FQDN and SERVICE_BUS_ENTITY_NAME to a queue name.');
  }
  if (env.SUPPORT_CREDENTIAL && (env.SUPPORT_CREDENTIAL !== 'azure-cli' || host !== '127.0.0.1')) {
    throw new Error('The azure-cli credential is only supported when bound to 127.0.0.1.');
  }
  const credential = env.SUPPORT_CREDENTIAL === 'azure-cli' ? new AzureCliCredential() : new ManagedIdentityCredential();
  const client = new ServiceBusClient(namespace, credential, { retryOptions: { maxRetries: 1, timeoutInMs: 10000 } });
  const sender = client.createSender(name);
  const withReceiver = async action => {
    const receiver = client.createReceiver(name, { receiveMode: 'peekLock' });
    try {
      return await action(receiver);
    } finally {
      await receiver.close();
    }
  };
  return {
    async send(ticket) {
      await sender.sendMessages({ messageId: ticket.id, body: ticket, contentType: 'application/json' });
    },
    peek: () => withReceiver(async receiver => {
      const messages = await receiver.peekMessages(10);
      return messages.map(message => message.body);
    }),
    completeNext: () => withReceiver(async receiver => {
      const [message] = await receiver.receiveMessages(1, { maxWaitTimeInMs: 2000 });
      if (!message) return null;
      await receiver.completeMessage(message);
      return message.body;
    }),
    close: () => client.close()
  };
}
