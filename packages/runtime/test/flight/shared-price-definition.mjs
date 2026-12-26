// The same operation the server preloads and the client renders.
export const product = {
  arity: 1,
  artifact: {
    kind: 'query',
    name: 'SharedPriceQuery',
    id: 'shared-price',
    document:
      'query SharedPriceQuery($id: ID!, $country: CountryCode, $language: LanguageCode) @inContext(country: $country, language: $language) { product(id: $id) { __typename id price } }',
    directives: { country: ['inContext', 'country'], language: ['inContext', 'language'] },
    typenames: ['Product'],
  },
  variables: (id) => [{ id }, id],
  read: (data) => data.product.price,
};
