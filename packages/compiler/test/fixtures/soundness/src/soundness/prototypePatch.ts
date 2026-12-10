import { ProtoShared, protoAuthor } from './prototypeDefs';

// Another module replaces a method on a class's prototype: every ProtoShared runs protoAuthor.
ProtoShared.prototype.render = protoAuthor;
