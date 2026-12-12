# Postgres with the Czech Hunspell dictionary in tsearch_data, which the baseline's
# activate_czech_hunspell_search() turns into the `czech` full-text configuration. Postgres
# rejects uppercase dictionary basenames, so the files are installed as cs_cz.
FROM postgres:16-bookworm
RUN apt-get update \
  && apt-get install -y --no-install-recommends hunspell-cs \
  && rm -rf /var/lib/apt/lists/* \
  && tsearch="$(pg_config --sharedir)/tsearch_data" \
  && install -m 0644 /usr/share/hunspell/cs_CZ.dic "$tsearch/cs_cz.dict" \
  && install -m 0644 /usr/share/hunspell/cs_CZ.aff "$tsearch/cs_cz.affix"
