/**
 * Composables barrel — import from '@/composables' instead of individual files.
 *
 * @example
 * import { useNotify, useConfirm, useAsync, useSupabaseAuth } from '@/composables'
 */
export { useAsync }          from './useAsync.js'
export { useClickOutside }   from './useClickOutside.js'
export { useConfirm }        from './useConfirm.js'
export { useModalSave }      from './useModalSave.js'
export { useNotify }         from './useNotify.js'
export { useOnlineStatus }   from './useOnlineStatus.js'
export { usePagination }     from './usePagination.js'
export { useSort }           from './useSort.js'
export { useSupabaseAuth }   from './useSupabaseAuth.js'
export { useTable }          from './useTable.js'
export { useTableSearch }    from './useTableSearch.js'
