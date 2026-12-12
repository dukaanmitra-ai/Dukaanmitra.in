import { MemoryNode } from '../types';
import { coreApi } from './coreApi';

export const memoryService = {
  async remember(
    storeId: string,
    entityName: string,
    type: MemoryNode['type'],
    relationship: string,
    targetEntityName: string,
    _properties: Record<string, unknown> = {}
  ) {
    try {
      await coreApi.createKnowledge(
        storeId,
        {
          kind: 'customer_pref',
          title: `${entityName} ${relationship} ${targetEntityName}`,
          content: JSON.stringify({ entityName, type, relationship, targetEntityName }),
          tags: [type, relationship],
          source: 'CHAT',
        },
        { role: 'STORE_MANAGER', storeId }
      );
      return true;
    } catch (error) {
      console.error('Memory error:', error);
      return false;
    }
  },

  async recall(storeId: string, queryText = '') {
    try {
      return await coreApi.listKnowledge(storeId, queryText, { role: 'VIEWER', storeId });
    } catch (error) {
      console.error('Memory recall error:', error);
      return [];
    }
  },
};
