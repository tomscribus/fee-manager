ALTER TABLE `data_sources` ADD `parent_ds_id` integer REFERENCES data_sources(id);
