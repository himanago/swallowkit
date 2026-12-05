// Merge this ui property into swallowkit.config.js (or its JSON equivalent).
module.exports = {
  ui: {
    models: {
      EditorialBrief: {
        basePath: '/owner/editorial-brief',
        classNames: {
          container: 'editor-crud', heading: 'editor-heading', panel: 'editor-panel',
          table: 'editor-table', tableHead: 'editor-table-head', row: 'editor-row',
          headerCell: 'editor-header-cell', cell: 'editor-cell', label: 'editor-label',
          input: 'editor-input', button: 'editor-button', link: 'editor-link',
          error: 'editor-error', text: 'editor-text', form: 'editor-form',
        },
        navigation: {
          listBack: '/owner', detailBack: '/owner/editorial-brief',
          createCancel: '/owner/editorial-brief', createSuccess: '/owner/editorial-brief',
          editCancel: '/owner/editorial-brief/{id}', editSuccess: '/owner/editorial-brief/{id}',
        },
      },
    },
  },
};
