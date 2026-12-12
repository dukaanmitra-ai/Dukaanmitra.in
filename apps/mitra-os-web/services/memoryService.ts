import { MemoryNode } from '../types';
import { coreApi } from './coreApi';

export function getShopMemoryCollectionPaths(shopId: string) {
  const cleanShopId = shopId.trim();
  if (!cleanShopId) {
    throw new Error("shopId is required for tenant-scoped graph memory.");
  }
  return {
    nodesPath: `shops/${cleanShopId}/memory_nodes`,
    relationsPath: `shops/${cleanShopId}/memory_relations`,
  };
}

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
      const cleanShopId = storeId.trim();
      if (!cleanShopId) return false;
      await coreApi.createKnowledge(
        cleanShopId,
        {
          kind: 'customer_pref',
          title: `${entityName} ${relationship} ${targetEntityName}`,
          content: JSON.stringify({ entityName, type, relationship, targetEntityName }),
          tags: [type, relationship],
          source: 'CHAT',
        },
        { role: 'STORE_MANAGER', storeId: cleanShopId }
      );
      return true;
    } catch (error) {
      console.error('Memory error:', error);
      return false;
    }
  },

  async recall(storeId: string, queryText = '') {
    try {
      const cleanShopId = storeId.trim();
      if (!cleanShopId) return [];
      return await coreApi.listKnowledge(cleanShopId, queryText, { role: 'VIEWER', storeId: cleanShopId });
    } catch (error) {
      console.error('Memory recall error:', error);
      return [];
    }
  },

  async getContext(storeId: string, entityName: string): Promise<string[]> {
    try {
      const cleanShopId = storeId.trim();
      if (!cleanShopId) return [];
      const docs = await coreApi.listKnowledge(cleanShopId, entityName, {
        role: 'VIEWER',
        storeId: cleanShopId,
      });
      return Array.isArray(docs)
        ? docs
            .map((d: Record<string, unknown>) => String(d.title || d.content || '').trim())
            .filter(Boolean)
        : [];
    } catch (err) {
      console.error('Context retrieval error:', err);
      return [];
    }
  },
};
