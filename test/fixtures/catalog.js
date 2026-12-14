/** @file A local catalog with two unsuitable hits ahead of the first verified release. */
export default {
  id: 'harbor',
  supportsOffline: true,
  search(term) {
    if (term === 'socket') throw Error('private outage');
    if (term === 'sunset') return [{ name: 'dusk' }];
    if (term !== 'compress') return [];
    return ['reef', 'tack', 'sail', 'mast'].map(name => ({ name }));
  },
  inspect({ name }) {
    return { status: ({ reef: 'unknown', tack: 'deprecated', dusk: 'archived' })[name] ?? 'verified' };
  },
};
