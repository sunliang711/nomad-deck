import type { ReactNode } from 'react';
import type { BuilderSchema, HCLDocument, NodePath } from '../../../lib/hclBuilder';
import type { listChildBlocks, listGroupPorts } from '../../../lib/hclVisualModel';
import type { BuilderWorkspace } from './builderWorkspace';
import type { BuilderState } from './useVisualJobBuilder';

/** Builder state once the HCL document and schema are loaded. */
export type ReadyBuilderState = Omit<BuilderState, 'document' | 'schema'> & { document: HCLDocument; schema: BuilderSchema };

/** Render functions of the builder, bound to the current context. */
export interface BuilderRenderers {
  renderVariableForm: (vPath: NodePath) => ReactNode;
  renderJobForm: (jPath: NodePath) => ReactNode;
  renderGroupForm: (gPath: NodePath) => ReactNode;
  renderServiceCards: (services: ReturnType<typeof listChildBlocks>, ports: ReturnType<typeof listGroupPorts>, emptyText: string) => ReactNode;
  renderTaskForm: (tPath: NodePath, gPath: NodePath) => ReactNode;
  renderTreeWorkspace: () => ReactNode;
}

/** Everything the builder's render functions read. */
export type BuilderContext = ReadyBuilderState & BuilderWorkspace & BuilderRenderers;
